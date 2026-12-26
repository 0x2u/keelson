package databases

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// The two vectors below are published by AWS: "get-vanilla" of the Signature Version 4 test suite, and the "GET
// Bucket Lifecycle" example of the S3 documentation (header signing with x-amz-content-sha256).
func TestSignatureV4MatchesTheAWSTestVectors(t *testing.T) {
	t.Run("get-vanilla", func(t *testing.T) {
		req, _ := http.NewRequest("GET", "https://example.amazonaws.com/", nil)
		s := signer{accessKey: "AKIDEXAMPLE", secretKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", region: "us-east-1", service: "service"}
		s.sign(req, emptySHA256, time.Date(2015, 8, 30, 12, 36, 0, 0, time.UTC))
		want := "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31"
		if got := req.Header.Get("Authorization"); got != want {
			t.Errorf("Authorization\n got  %s\n want %s", got, want)
		}
	})
	t.Run("s3 get bucket lifecycle", func(t *testing.T) {
		req, _ := http.NewRequest("GET", "https://examplebucket.s3.amazonaws.com/?lifecycle", nil)
		req.Header.Set("X-Amz-Content-Sha256", emptySHA256)
		s := signer{accessKey: "AKIAIOSFODNN7EXAMPLE", secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1", service: "s3"}
		s.sign(req, emptySHA256, time.Date(2013, 5, 24, 0, 0, 0, 0, time.UTC))
		want := "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543"
		if got := req.Header.Get("Authorization"); got != want {
			t.Errorf("Authorization\n got  %s\n want %s", got, want)
		}
	})
}

func TestEscaping(t *testing.T) {
	if got := escapePath("/b/keelson prod/shop/a+b~c.dump"); got != "/b/keelson%20prod/shop/a%2Bb~c.dump" {
		t.Errorf("path %q", got)
	}
	q := url.Values{"prefix": {"a b/c"}, "list-type": {"2"}}
	if got := canonicalQuery(q); got != "list-type=2&prefix=a%20b%2Fc" {
		t.Errorf("query %q", got)
	}
}

// fakeS3 is a path-style bucket in memory.
type fakeS3 struct {
	mu       sync.Mutex
	objects  map[string][]byte // "bucket/key"
	pageSize int
	requests []string
	auth     []string
	hashes   []string
	listed   []string // continuation tokens seen
	failPut  bool
	headLies bool
	// failFirst answers the first N uploads with a 503; puts counts the uploads received.
	failFirst int
	puts      int
	// uploads are the multipart uploads under way, by id; completes counts the requests that ended one, and onComplete,
	// when set, may answer the nth of them itself (it says whether it did).
	uploads    map[string]*fakeUpload
	started    int
	completes  int
	onComplete func(n int, w http.ResponseWriter, finish func()) bool
}

type fakeUpload struct {
	path  string
	at    time.Time
	parts map[int][]byte
}

// multipart answers the requests of an upload in parts, and reports whether r is one.
func (f *fakeS3) multipart(w http.ResponseWriter, r *http.Request, path string) bool {
	q := r.URL.Query()
	id := q.Get("uploadId")
	switch {
	case r.Method == "GET" && q.Has("uploads"):
		io.WriteString(w, "<ListMultipartUploadsResult>")
		for id, u := range f.uploads {
			key := strings.TrimPrefix(u.path, "my-backups/")
			if strings.HasPrefix(key, q.Get("prefix")) {
				fmt.Fprintf(w, "<Upload><Key>%s</Key><UploadId>%s</UploadId><Initiated>%s</Initiated></Upload>", key, id, u.at.Format(time.RFC3339))
			}
		}
		io.WriteString(w, "</ListMultipartUploadsResult>")
	case r.Method == "POST" && q.Has("uploads"):
		f.started++
		id = fmt.Sprintf("up/%d+", f.started)
		if f.uploads == nil {
			f.uploads = map[string]*fakeUpload{}
		}
		f.uploads[id] = &fakeUpload{path: path, parts: map[int][]byte{}}
		fmt.Fprintf(w, "<InitiateMultipartUploadResult><UploadId>%s</UploadId></InitiateMultipartUploadResult>", id)
	case id == "":
		return false
	case f.uploads[id] == nil:
		w.WriteHeader(404)
		io.WriteString(w, `<Error><Code>NoSuchUpload</Code><Message>gone</Message></Error>`)
	case r.Method == "DELETE":
		delete(f.uploads, id)
		w.WriteHeader(204)
	case r.Method == "PUT":
		f.puts++
		if f.puts <= f.failFirst {
			w.WriteHeader(503)
			return true
		}
		if f.failPut {
			w.WriteHeader(403)
			return true
		}
		body, _ := io.ReadAll(r.Body)
		sum := sha256.Sum256(body)
		if hex.EncodeToString(sum[:]) != r.Header.Get("X-Amz-Content-Sha256") {
			w.WriteHeader(400)
			return true
		}
		n, _ := strconv.Atoi(q.Get("partNumber"))
		f.uploads[id].parts[n] = body
		w.Header().Set("ETag", fmt.Sprintf("%q", hex.EncodeToString(sum[:4])))
	case r.Method == "POST":
		f.completes++
		var asked struct {
			Parts []uploadedPart `xml:"Part"`
		}
		body, _ := io.ReadAll(r.Body)
		xml.Unmarshal(body, &asked)
		finish := func() {
			var whole []byte
			for _, p := range asked.Parts {
				part := f.uploads[id].parts[p.PartNumber]
				if sum := sha256.Sum256(part); p.ETag == fmt.Sprintf("%q", hex.EncodeToString(sum[:4])) {
					whole = append(whole, part...)
				}
			}
			f.objects[path] = whole
			delete(f.uploads, id)
		}
		if f.onComplete != nil && f.onComplete(f.completes, w, finish) {
			return true
		}
		if _, taken := f.objects[path]; taken && r.Header.Get("If-None-Match") == "*" {
			w.WriteHeader(412)
			return true
		}
		finish()
		io.WriteString(w, `<?xml version="1.0"?><CompleteMultipartUploadResult><ETag>x</ETag></CompleteMultipartUploadResult>`)
	}
	return true
}

func (f *fakeS3) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.requests = append(f.requests, r.Method+" "+r.URL.RequestURI())
	f.auth = append(f.auth, r.Header.Get("Authorization"))
	f.hashes = append(f.hashes, r.Header.Get("X-Amz-Content-Sha256"))
	path := strings.TrimPrefix(r.URL.Path, "/")
	switch {
	case f.multipart(w, r, path):
	case r.Method == "PUT":
		f.puts++
		if f.puts <= f.failFirst {
			w.WriteHeader(503)
			io.WriteString(w, `<Error><Code>SlowDown</Code><Message>Please reduce your request rate.</Message></Error>`)
			return
		}
		if f.failPut {
			w.WriteHeader(403)
			io.WriteString(w, `<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>`)
			return
		}
		if _, taken := f.objects[path]; taken && r.Header.Get("If-None-Match") == "*" {
			w.WriteHeader(412)
			io.WriteString(w, `<Error><Code>PreconditionFailed</Code><Message>At least one of the pre-conditions you specified did not hold</Message></Error>`)
			return
		}
		body, _ := io.ReadAll(r.Body)
		sum := sha256.Sum256(body)
		if hex.EncodeToString(sum[:]) != r.Header.Get("X-Amz-Content-Sha256") {
			w.WriteHeader(400)
			io.WriteString(w, `<Error><Code>XAmzContentSHA256Mismatch</Code><Message>bad hash</Message></Error>`)
			return
		}
		f.objects[path] = body
	case r.Method == "HEAD":
		b, ok := f.objects[path]
		if !ok {
			w.WriteHeader(404)
			return
		}
		n := len(b)
		if f.headLies {
			n++
		}
		w.Header().Set("Content-Length", fmt.Sprint(n))
	case r.Method == "GET" && r.URL.Query().Get("list-type") == "2":
		f.list(w, r, strings.TrimSuffix(path, "/"))
	case r.Method == "GET":
		b, ok := f.objects[path]
		if !ok {
			w.WriteHeader(404)
			io.WriteString(w, `<Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>`)
			return
		}
		w.Write(b)
	case r.Method == "DELETE":
		delete(f.objects, path)
		w.WriteHeader(204)
	}
}

func (f *fakeS3) list(w http.ResponseWriter, r *http.Request, bucket string) {
	q := r.URL.Query()
	prefix := q.Get("prefix")
	var keys []string
	for p := range f.objects {
		if key, ok := strings.CutPrefix(p, bucket+"/"); ok && strings.HasPrefix(key, prefix) {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	start := 0
	if tok := q.Get("continuation-token"); tok != "" {
		f.listed = append(f.listed, tok)
		for i, k := range keys {
			if k == tok {
				start = i + 1
			}
		}
	}
	end := len(keys)
	truncated := false
	if f.pageSize > 0 && start+f.pageSize < end {
		end, truncated = start+f.pageSize, true
	}
	var b strings.Builder
	b.WriteString(`<?xml version="1.0"?><ListBucketResult>`)
	fmt.Fprintf(&b, "<IsTruncated>%t</IsTruncated>", truncated)
	if truncated {
		fmt.Fprintf(&b, "<NextContinuationToken>%s</NextContinuationToken>", keys[end-1])
	}
	for _, k := range keys[start:end] {
		fmt.Fprintf(&b, "<Contents><Key>%s</Key><Size>%d</Size></Contents>", k, len(f.objects[bucket+"/"+k]))
	}
	b.WriteString("</ListBucketResult>")
	io.WriteString(w, b.String())
}

func newTestS3(t *testing.T, prefix string) (*s3Client, *fakeS3) {
	t.Helper()
	f := &fakeS3{objects: map[string][]byte{}}
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	c := newS3(s3Config{Endpoint: srv.URL, Region: "eu-west-1", Bucket: "my-backups", Prefix: prefix, AccessKeyID: "AKIA"}, "secret", srv.Client())
	c.now = func() time.Time { return time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC) }
	return c, f
}

func writeTemp(t *testing.T, content string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "f")
	if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestS3PutVerifiesGetsListsAndDeletes(t *testing.T) {
	c, f := newTestS3(t, "keelson/prod")
	ctx := t.Context()

	src := writeTemp(t, "ciphertext bytes")
	if err := c.Put(ctx, "shop/shop-20260101T030000Z.dump.age", src); err != nil {
		t.Fatal(err)
	}
	if got := string(f.objects["my-backups/keelson/prod/shop/shop-20260101T030000Z.dump.age"]); got != "ciphertext bytes" {
		t.Fatalf("stored %q", got)
	}
	sum := sha256.Sum256([]byte("ciphertext bytes"))
	if f.hashes[0] != hex.EncodeToString(sum[:]) {
		t.Errorf("the PUT must carry the hash of its payload, got %q", f.hashes[0])
	}
	if f.requests[0] != "PUT /my-backups/keelson/prod/shop/shop-20260101T030000Z.dump.age" || !strings.HasPrefix(f.requests[1], "HEAD ") {
		t.Errorf("requests: %v", f.requests)
	}
	if !strings.Contains(f.auth[0], "Credential=AKIA/20260102/eu-west-1/s3/aws4_request") || !strings.Contains(f.auth[0], "SignedHeaders=host;x-amz-content-sha256;x-amz-date") {
		t.Errorf("authorization %q", f.auth[0])
	}

	dst := filepath.Join(t.TempDir(), "got")
	if err := c.Get(ctx, "shop/shop-20260101T030000Z.dump.age", dst); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(dst); string(b) != "ciphertext bytes" {
		t.Errorf("downloaded %q", b)
	}

	objs, err := c.List(ctx, "shop/")
	if err != nil || len(objs) != 1 || objs[0].Key != "shop/shop-20260101T030000Z.dump.age" || objs[0].Size != 16 {
		t.Errorf("keys are relative to the prefix: %+v %v", objs, err)
	}

	if err := c.Delete(ctx, "shop/shop-20260101T030000Z.dump.age"); err != nil || len(f.objects) != 0 {
		t.Errorf("%v %v", err, f.objects)
	}
	if err := c.Get(ctx, "shop/missing", dst); err == nil || !strings.Contains(err.Error(), "NoSuchKey") {
		t.Errorf("a refusal carries the store's code: %v", err)
	}
}

func TestS3ListFollowsEveryPage(t *testing.T) {
	c, f := newTestS3(t, "")
	f.pageSize = 2
	for i := 1; i <= 5; i++ {
		f.objects[fmt.Sprintf("my-backups/shop/shop-2026010%dT030000Z.dump.age", i)] = []byte("x")
	}
	f.objects["my-backups/other/x"] = []byte("y")

	objs, err := c.List(t.Context(), "shop/")
	if err != nil || len(objs) != 5 {
		t.Fatalf("want 5 objects over 3 pages, got %d (%v)", len(objs), err)
	}
	if len(f.listed) != 2 {
		t.Errorf("want 2 continuation requests, got %v", f.listed)
	}
	if objs[0].Key != "shop/shop-20260101T030000Z.dump.age" || objs[4].Key != "shop/shop-20260105T030000Z.dump.age" {
		t.Errorf("%+v", objs)
	}
	for _, r := range f.requests {
		if !strings.Contains(r, "prefix=shop%2F") || !strings.Contains(r, "list-type=2") {
			t.Errorf("list request %q", r)
		}
	}
}

func TestS3UploadFailuresAreReported(t *testing.T) {
	c, f := newTestS3(t, "")
	src := writeTemp(t, "data")

	f.failPut = true
	if err := c.Put(t.Context(), "shop/x", src); err == nil || !strings.Contains(err.Error(), "403") || !strings.Contains(err.Error(), "AccessDenied") {
		t.Errorf("a refused upload must say why: %v", err)
	}
	f.failPut = false
	f.headLies = true
	if err := c.Put(t.Context(), "shop/x", src); err == nil || !strings.Contains(err.Error(), "verify the upload") {
		t.Errorf("a size that differs after the upload must fail it: %v", err)
	}
}

func TestS3SecretIsReadFromItsConnectionAtEveryRun(t *testing.T) {
	conns := &fakeConns{conns: map[string]fakeConn{"s3/offsite": {
		plain:  map[string]string{"endpoint": "https://s3.example.com", "region": "r", "bucket": "bucket", "access_key_id": "A"},
		secret: map[string]string{"secret_access_key": "first"},
	}}}
	svc := New(Options{Connections: conns, DataDir: t.TempDir()})
	d := model.Destination{Connection: "s3/offsite"}
	dest, err := svc.newDestination(d, http.DefaultClient)
	if err != nil || dest.(*s3Client).signer.secretKey != "first" {
		t.Fatalf("%v %+v", err, dest)
	}
	conns.conns["s3/offsite"] = fakeConn{plain: conns.conns["s3/offsite"].plain, secret: map[string]string{"secret_access_key": "rotated"}}
	dest, _ = svc.newDestination(d, http.DefaultClient)
	if dest.(*s3Client).signer.secretKey != "rotated" {
		t.Error("a rotated secret must be used by the next run")
	}
	conns.conns["s3/offsite"] = fakeConn{plain: conns.conns["s3/offsite"].plain, secret: map[string]string{"secret_access_key": ""}}
	if _, err := svc.newDestination(d, http.DefaultClient); !errors.Is(err, ErrSecret) {
		t.Errorf("an empty secret is an error: %v", err)
	}
}

func TestS3ConfigRefusesWhatWouldEndUpInAURLOrAKeyWrong(t *testing.T) {
	good := s3Config{Endpoint: "https://s3.example.com", Region: "r", Bucket: "my-bucket", Prefix: "a/b", AccessKeyID: "A"}
	if err := good.validate(); err != nil {
		t.Fatalf("a good one: %v", err)
	}
	if err := (s3Config{Endpoint: "http://127.0.0.1:9000", Region: "r", Bucket: "my-bucket", AccessKeyID: "A"}).validate(); err != nil {
		t.Errorf("plain http is accepted on a loopback host: %v", err)
	}
	for name, mutate := range map[string]func(*s3Config){
		"plain http":        func(c *s3Config) { c.Endpoint = "http://s3.example.com" },
		"endpoint path":     func(c *s3Config) { c.Endpoint = "https://s3.example.com/x" },
		"endpoint userinfo": func(c *s3Config) { c.Endpoint = "https://u:p@s3.example.com" },
		"no region":         func(c *s3Config) { c.Region = "" },
		"bad bucket":        func(c *s3Config) { c.Bucket = "Not_A_Bucket" },
		"leading slash":     func(c *s3Config) { c.Prefix = "/a" },
		"trailing slash":    func(c *s3Config) { c.Prefix = "a/" },
		"dot segment":       func(c *s3Config) { c.Prefix = "a/../b" },
		"no access key":     func(c *s3Config) { c.AccessKeyID = "" },
	} {
		c := good
		mutate(&c)
		if err := c.validate(); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
}

func TestS3PutNeverReplacesAnObject(t *testing.T) {
	c, f := newTestS3(t, "")
	key := "shop/shop-20260101T030000Z.dump.age"
	if err := c.Put(t.Context(), key, writeTemp(t, "first")); err != nil {
		t.Fatal(err)
	}
	err := c.Put(t.Context(), key, writeTemp(t, "second"))
	if !errors.Is(err, ErrExists) {
		t.Fatalf("a taken key is ErrExists (412 on If-None-Match), got %v", err)
	}
	if got := string(f.objects["my-backups/"+key]); got != "first" {
		t.Errorf("the object was replaced: %q", got)
	}
	// Any other refusal is not a conflict.
	f.failPut = true
	if err := c.Put(t.Context(), "shop/other", writeTemp(t, "x")); err == nil || errors.Is(err, ErrExists) {
		t.Errorf("a 403 is not a conflict: %v", err)
	}
}

// partsS3 is a store whose uploads above 8 bytes go in parts of 5.
func partsS3(t *testing.T) (*s3Client, *fakeS3) {
	was := putBackoff
	t.Cleanup(func() { putBackoff = was })
	putBackoff = time.Millisecond
	c, f := newTestS3(t, "keelson")
	c.maxPut, c.partSize = 8, 5
	return c, f
}

const partsKey, partsPath, partsBody = "shop/a", "my-backups/keelson/shop/a", "0123456789ab"

func TestS3LargeUploadGoesInPartsEachTriedAgain(t *testing.T) {
	c, f := partsS3(t)
	f.failFirst = 2 // the first part is sent three times
	if err := c.Put(t.Context(), partsKey, writeTemp(t, partsBody)); err != nil {
		t.Fatal(err)
	}
	if got := string(f.objects[partsPath]); got != partsBody || f.puts != 5 || len(f.uploads) != 0 {
		t.Errorf("stored %q with %d requests, %d uploads left", got, f.puts, len(f.uploads))
	}
	// What one PUT carries still goes in one.
	if err := c.Put(t.Context(), "shop/small", writeTemp(t, "01234567")); err != nil || f.started != 1 {
		t.Errorf("%v, %d uploads in parts", err, f.started)
	}
	// Never over an object, and nothing is sent to find out.
	puts := f.puts
	if err := c.Put(t.Context(), partsKey, writeTemp(t, "another content")); !errors.Is(err, ErrExists) || f.puts != puts {
		t.Errorf("a taken key: %v, %d parts sent", err, f.puts-puts)
	}
	if string(f.objects[partsPath]) != partsBody {
		t.Error("the object was replaced")
	}
}

func TestS3LargeUploadThatFailsLeavesNoPart(t *testing.T) {
	c, f := partsS3(t)
	f.failPut = true
	if err := c.Put(t.Context(), partsKey, writeTemp(t, partsBody)); err == nil || !strings.Contains(err.Error(), "part 1") || !strings.Contains(err.Error(), "403") {
		t.Errorf("%v", err)
	}
	if f.puts != 1 || len(f.uploads) != 0 || len(f.objects) != 0 {
		t.Errorf("%d parts sent, %d uploads and %d objects left", f.puts, len(f.uploads), len(f.objects))
	}

	// The upload another agent makes of the same key at the same moment wins.
	c, f = partsS3(t)
	f.onComplete = func(_ int, w http.ResponseWriter, _ func()) bool {
		f.objects[partsPath] = []byte("theirs")
		return false
	}
	if err := c.Put(t.Context(), partsKey, writeTemp(t, partsBody)); !errors.Is(err, ErrExists) {
		t.Errorf("%v", err)
	}
	if string(f.objects[partsPath]) != "theirs" || len(f.uploads) != 0 {
		t.Errorf("%q, %d uploads left", f.objects[partsPath], len(f.uploads))
	}
}

// The store answers 200 before it makes the object of the parts, and an answer can be lost once it did.
func TestS3TheEndOfALargeUploadIsChecked(t *testing.T) {
	inBody := `<Error><Code>InternalError</Code><Message>We encountered an internal error.</Message></Error>`
	for name, tc := range map[string]struct {
		on    func(n int, w http.ResponseWriter, finish func()) bool
		fails bool
	}{
		"an error in a 200, once": {on: func(n int, w http.ResponseWriter, _ func()) bool {
			if n == 1 {
				io.WriteString(w, inBody)
			}
			return n == 1
		}},
		"an error in a 200, always": {on: func(_ int, w http.ResponseWriter, _ func()) bool {
			io.WriteString(w, inBody)
			return true
		}, fails: true},
		"a lost answer": {on: func(n int, w http.ResponseWriter, finish func()) bool {
			if n == 1 {
				finish()
				w.WriteHeader(500)
			}
			return n == 1
		}},
	} {
		t.Run(name, func(t *testing.T) {
			c, f := partsS3(t)
			f.onComplete = tc.on
			err := c.Put(t.Context(), partsKey, writeTemp(t, partsBody))
			if tc.fails {
				if err == nil || !strings.Contains(err.Error(), "InternalError") || len(f.uploads) != 0 || len(f.objects) != 0 {
					t.Errorf("%v, %d uploads and %d objects left", err, len(f.uploads), len(f.objects))
				}
				return
			}
			if err != nil || string(f.objects[partsPath]) != partsBody {
				t.Errorf("%v, stored %q", err, f.objects[partsPath])
			}
		})
	}
}

func TestS3LargeUploadRemovesWhatAnInterruptedOneLeft(t *testing.T) {
	c, f := partsS3(t)
	now := c.now()
	f.uploads = map[string]*fakeUpload{
		"old":     {path: "my-backups/keelson/shop/old", at: now.Add(-48 * time.Hour)},
		"running": {path: "my-backups/keelson/shop/new", at: now.Add(-time.Hour)},
		"other":   {path: "my-backups/keelson/blog/old", at: now.Add(-48 * time.Hour)},
	}
	if err := c.Put(t.Context(), partsKey, writeTemp(t, partsBody)); err != nil {
		t.Fatal(err)
	}
	if f.uploads["old"] != nil || f.uploads["running"] == nil || f.uploads["other"] == nil || len(f.uploads) != 2 {
		t.Errorf("left: %v", f.uploads)
	}
}

func TestS3ClientDoesNotFollowRedirects(t *testing.T) {
	var elsewhere atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { elsewhere.Add(1) }))
	t.Cleanup(other.Close)
	var origin atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin.Add(1)
		http.Redirect(w, r, other.URL+r.URL.Path, http.StatusTemporaryRedirect)
	}))
	t.Cleanup(srv.Close)

	c := newS3(s3Config{Endpoint: srv.URL, Region: "r", Bucket: "b", AccessKeyID: "A"}, "secret", newHTTPClient(time.Minute))
	src := writeTemp(t, "ciphertext")
	for name, call := range map[string]func() error{
		"put":    func() error { return c.Put(t.Context(), "shop/x", src) },
		"get":    func() error { return c.Get(t.Context(), "shop/x", filepath.Join(t.TempDir(), "o")) },
		"list":   func() error { _, err := c.List(t.Context(), "shop/"); return err },
		"delete": func() error { return c.Delete(t.Context(), "shop/x") },
	} {
		err := call()
		if err == nil || !strings.Contains(err.Error(), "307") || !strings.Contains(err.Error(), "redirects are not followed") {
			t.Errorf("%s: a redirect is an error that says so: %v", name, err)
		}
	}
	if elsewhere.Load() != 0 {
		t.Errorf("the client followed a redirect %d times", elsewhere.Load())
	}
}

func TestS3ClientGivesUpOnAStoreThatNeverAnswers(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-release }))
	t.Cleanup(func() { close(release); srv.Close() })
	c := newS3(s3Config{Endpoint: srv.URL, Region: "r", Bucket: "b", AccessKeyID: "A"}, "secret", newHTTPClient(100*time.Millisecond))
	start := time.Now()
	if _, err := c.List(t.Context(), "shop/"); err == nil || time.Since(start) > 5*time.Second {
		t.Errorf("a store that sends no answer must time out: %v after %s", err, time.Since(start))
	}
}

// A store that answers 5xx for a moment must not cost a backup that took twenty minutes to make; a refusal is final.
func TestS3UploadIsTriedAgainAfterAServerErrorButNotAfterARefusalOrAnExistingKey(t *testing.T) {
	was := putBackoff
	t.Cleanup(func() { putBackoff = was })
	putBackoff = time.Millisecond
	src := writeTemp(t, "ciphertext")

	c, f := newTestS3(t, "")
	f.failFirst = 2
	if err := c.Put(t.Context(), "shop/a", src); err != nil {
		t.Fatalf("two 503s then a success must succeed: %v", err)
	}
	if f.puts != 3 || string(f.objects["my-backups/shop/a"]) != "ciphertext" {
		t.Errorf("%d uploads, stored %q", f.puts, f.objects["my-backups/shop/a"])
	}

	c, f = newTestS3(t, "")
	f.failFirst = 100
	if err := c.Put(t.Context(), "shop/a", src); err == nil || !strings.Contains(err.Error(), "503") {
		t.Fatalf("a store that keeps failing fails the upload: %v", err)
	}
	if f.puts != putAttempts {
		t.Errorf("%d attempts, want %d", f.puts, putAttempts)
	}

	c, f = newTestS3(t, "")
	f.failPut = true // 403
	if err := c.Put(t.Context(), "shop/a", src); err == nil {
		t.Fatal("a refused upload fails")
	}
	if f.puts != 1 {
		t.Errorf("a refusal is not retried: %d attempts", f.puts)
	}

	c, f = newTestS3(t, "")
	f.objects["my-backups/shop/a"] = []byte("old")
	if err := c.Put(t.Context(), "shop/a", src); !errors.Is(err, ErrExists) {
		t.Fatalf("%v", err)
	}
	if f.puts != 1 || string(f.objects["my-backups/shop/a"]) != "old" {
		t.Errorf("a taken key is neither retried nor replaced: %d attempts, %q", f.puts, f.objects["my-backups/shop/a"])
	}
}
