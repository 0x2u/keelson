package secrets

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

func issueNames(err error) []string {
	var inv *InvalidError
	if !errors.As(err, &inv) {
		return nil
	}
	var out []string
	for _, is := range inv.Issues {
		out = append(out, is.Name)
	}
	slices.Sort(out)
	return out
}

func TestTelegramConnectionOnlyTakesItsSecretFields(t *testing.T) {
	s := openStore(t)
	err := s.PutConnection("telegram/ops", map[string]string{"chat_id": "-100", "bogus": canary})
	names := issueNames(err)
	for _, want := range []string{"chat_id", "bogus", "token"} {
		if !slices.Contains(names, want) {
			t.Errorf("no issue for %q: %v", want, err)
		}
	}
	var inv *InvalidError
	errors.As(err, &inv)
	for _, is := range inv.Issues {
		if is.Name == "chat_id" && !strings.Contains(is.Message, "server.yaml") {
			t.Errorf("the message must say where a non-secret field goes: %q", is.Message)
		}
	}
	if s.HasConnection("telegram/ops") {
		t.Fatal("a refused write stores nothing")
	}

	if err := s.PutConnection("telegram/ops", map[string]string{"token": canary}); err != nil {
		t.Fatal(err)
	}
	if !s.HasConnection("telegram/ops") {
		t.Fatal("HasConnection after a valid first write")
	}
	got, err := s.Connection("telegram/ops")
	if err != nil || len(got) != 1 || got["token"].Reveal() != canary {
		t.Fatalf("Connection = %v, %v", got, err)
	}
	// A later write may rotate the one field: the others are kept.
	if err := s.PutConnection("telegram/ops", map[string]string{"token": "second"}); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.Connection("telegram/ops"); got["token"].Reveal() != "second" {
		t.Error("rotation")
	}
	if err := s.PutConnection("telegram/ops", map[string]string{"token": ""}); err == nil {
		t.Error("an empty secret is refused")
	}
	if err := s.PutConnection("telegram/ops", map[string]string{"token": "a\x00b"}); err == nil {
		t.Error("a NUL is refused")
	}
}

func TestS3ConnectionRequiresItsSecretOnTheFirstWriteOnly(t *testing.T) {
	s := openStore(t)
	if err := s.PutConnection("s3/backups", map[string]string{}); !slices.Contains(issueNames(err), "secret_access_key") {
		t.Fatalf("got %v", err)
	}
	if err := s.PutConnection("s3/backups", map[string]string{"access_key_id": "AKIA"}); err == nil {
		t.Fatal("access_key_id is not secret: it belongs to server.yaml")
	}
	if err := s.PutConnection("s3/backups", map[string]string{"secret_access_key": canary}); err != nil {
		t.Fatal(err)
	}
	if err := s.PutConnection("s3/backups", map[string]string{"secret_access_key": "rotated"}); err != nil {
		t.Fatal(err)
	}
	if err := s.PutConnection("s3/backups", nil); err != nil {
		t.Fatalf("a write that changes nothing is not an error once the connection exists: %v", err)
	}
}

func TestTokenConnectionHoldsOneValue(t *testing.T) {
	s := openStore(t)
	if err := s.PutConnection("token/npm", map[string]string{"token": "x"}); !slices.Contains(issueNames(err), "token") {
		t.Errorf("only %q is a field of a token connection: %v", TokenField, err)
	}
	if err := s.PutConnection("token/npm", map[string]string{TokenField: "npm_abc"}); err != nil {
		t.Fatal(err)
	}
	if !s.HasConnection("token/npm") {
		t.Error("HasConnection")
	}
	if err := s.UnsetConnection("token/npm", TokenField); err == nil {
		t.Error("the value of a token cannot be removed: delete the connection")
	}
}

func TestVariablesConnectionTakesAnyVariableName(t *testing.T) {
	s := openStore(t)
	if err := s.PutConnection("variables/queue", map[string]string{"QUEUE_URL": "amqp://x", "QUEUE_TOKEN": canary}); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"lower", "9A", "PATH", "KEELSON_X", "A-B", ""} {
		if err := s.PutConnection("variables/queue", map[string]string{bad: "x"}); err == nil {
			t.Errorf("%q must be refused as a variable name", bad)
		}
	}
	if err := s.PutConnection("variables/queue", map[string]string{"QUEUE_URL": ""}); err == nil {
		t.Error("an empty value is refused")
	}
	if err := s.PutConnection("variables/empty", nil); err == nil {
		t.Error("a variables connection with nothing in it is refused")
	}
	if s.HasConnection("variables/empty") {
		t.Error("nothing was written")
	}
	if err := s.UnsetConnection("variables/queue", "QUEUE_URL"); err != nil {
		t.Fatal(err)
	}
	got, _ := s.Connection("variables/queue")
	if len(got) != 1 || got["QUEUE_TOKEN"].Reveal() != canary {
		t.Errorf("after UnsetConnection: %v", got)
	}
	if err := s.UnsetConnection("variables/queue", "QUEUE_TOKEN"); err != nil {
		t.Fatal(err)
	}
	if s.HasConnection("variables/queue") {
		t.Error("a variables connection without any key is gone")
	}
}

func TestConnectionTypesThatAreNotForAnAgentAreRefused(t *testing.T) {
	s := openStore(t)
	err := s.PutConnection("github/main", map[string]string{"token": canary})
	if err == nil || strings.Contains(err.Error(), canary) {
		t.Errorf("dashboard connections are never stored on a server: %v", err)
	}
	if err := s.PutConnection("nope/x", map[string]string{"token": "x"}); err == nil {
		t.Error("an unknown type is refused")
	}
	if _, err := os.Stat(filepath.Join(s.connRoot, "github")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("nothing is created for a refused type: %v", err)
	}
}

func TestConnectionNotFound(t *testing.T) {
	s := openStore(t)
	if _, err := s.Connection("telegram/ops"); !errors.Is(err, ErrNotFound) {
		t.Errorf("Connection: %v", err)
	}
	if _, err := s.Fingerprint("telegram/ops"); !errors.Is(err, ErrNotFound) {
		t.Errorf("Fingerprint: %v", err)
	}
	if ok, err := s.DeleteConnection("telegram/ops"); ok || err != nil {
		t.Errorf("DeleteConnection: %v, %v", ok, err)
	}
	if s.HasConnection("telegram/ops") {
		t.Error("HasConnection")
	}
}

func TestAConnectionMissingARequiredFieldIsNotThere(t *testing.T) {
	s := openStore(t)
	p := filepath.Join(s.connRoot, "telegram", "ops")
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(header+"\nother=\"x\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if s.HasConnection("telegram/ops") {
		t.Error("a telegram connection without a token is not usable")
	}
}

func TestListConnectionsHasNoValuesAndSaysWhatIsSet(t *testing.T) {
	s := openStore(t)
	if got, err := s.ListConnections(); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("empty store: %v, %v", got, err)
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(s.PutConnection("telegram/ops", map[string]string{"token": canary}))
	must(s.PutConnection("variables/queue", map[string]string{"B_KEY": canary, "A_KEY": canary}))
	must(s.PutConnection("s3/backups", map[string]string{"secret_access_key": canary}))
	got, err := s.ListConnections()
	must(err)
	var names []string
	for _, c := range got {
		names = append(names, c.Name)
	}
	if !slices.Equal(names, []string{"s3/backups", "telegram/ops", "variables/queue"}) {
		t.Fatalf("names: %v", names)
	}
	if got[2].Type != "variables" || !slices.Equal(got[2].Set, []string{"A_KEY", "B_KEY"}) {
		t.Errorf("variables: %+v", got[2])
	}
	if got[1].UpdatedAt.IsZero() {
		t.Error("no update time")
	}
	if shown := sprintAll(got); strings.Contains(shown, canary) {
		t.Errorf("ListConnections leaks: %s", shown)
	}
	// A stray file and a leftover are not connections.
	must(os.WriteFile(filepath.Join(s.connRoot, "telegram", "x.json"), []byte("x"), 0o600))
	must(os.WriteFile(filepath.Join(s.connRoot, "telegram", "ops"+tmpMark+"1"), []byte("x"), 0o600))
	if again, err := s.ListConnections(); err != nil || len(again) != 3 {
		t.Errorf("%v, %v", again, err)
	}
	if ok, err := s.DeleteConnection("telegram/ops"); !ok || err != nil {
		t.Fatal(ok, err)
	}
	if again, _ := s.ListConnections(); len(again) != 2 {
		t.Errorf("after delete: %v", again)
	}
}

func TestFingerprintIsStableChangesOnRotationAndShowsNoValue(t *testing.T) {
	dir := t.TempDir()
	s := openAt(t, dir)
	clock(s, t0)
	if err := s.PutConnection("telegram/ops", map[string]string{"token": canary}); err != nil {
		t.Fatal(err)
	}
	fp, err := s.Fingerprint("telegram/ops")
	if err != nil {
		t.Fatal(err)
	}
	if !regexp.MustCompile(`^[0-9a-f]{64}$`).MatchString(fp) || strings.Contains(fp, canary) {
		t.Fatalf("fingerprint %q", fp)
	}
	again, _ := s.Fingerprint("telegram/ops")
	if again != fp {
		t.Error("stable")
	}
	// The same secret written again, at another time: the same fingerprint.
	if err := s.PutConnection("telegram/ops", map[string]string{"token": canary}); err != nil {
		t.Fatal(err)
	}
	if again, _ := s.Fingerprint("telegram/ops"); again != fp {
		t.Error("rewriting the same secret must not change the fingerprint")
	}
	// A reopened store, same directory: the key was kept.
	if reopened, _ := openAt(t, dir).Fingerprint("telegram/ops"); reopened != fp {
		t.Error("the key must survive a restart")
	}
	// Rotation changes it.
	if err := s.PutConnection("telegram/ops", map[string]string{"token": canary + "x"}); err != nil {
		t.Fatal(err)
	}
	rotated, _ := s.Fingerprint("telegram/ops")
	if rotated == fp {
		t.Error("rotation must change the fingerprint")
	}
	// The name is part of it: two connections with one secret do not look alike.
	if err := s.PutConnection("telegram/other", map[string]string{"token": canary + "x"}); err != nil {
		t.Fatal(err)
	}
	if other, _ := s.Fingerprint("telegram/other"); other == rotated {
		t.Error("two connections must have two fingerprints")
	}
	// Another deploy secret gives another fingerprint; the same one, in another store, gives the same.
	otherSecret, err := Open(t.TempDir(), []byte("another-deploy-secret"))
	if err != nil {
		t.Fatal(err)
	}
	same := openStore(t)
	for _, st := range []*Store{otherSecret, same} {
		if err := st.PutConnection("telegram/ops", map[string]string{"token": canary + "x"}); err != nil {
			t.Fatal(err)
		}
	}
	if fp2, _ := otherSecret.Fingerprint("telegram/ops"); fp2 == rotated {
		t.Error("the key comes from the deploy secret")
	}
	if fp2, _ := same.Fingerprint("telegram/ops"); fp2 != rotated {
		t.Error("two servers with one deploy secret and one secret agree")
	}
	// The fields are framed: moving a byte between a field and its name does not collide.
	if err := s.PutConnection("variables/a", map[string]string{"AB": "C"}); err != nil {
		t.Fatal(err)
	}
	if err := s.PutConnection("variables/b", map[string]string{"A": "BC"}); err != nil {
		t.Fatal(err)
	}
	fa, _ := s.Fingerprint("variables/a")
	fb, _ := s.Fingerprint("variables/b")
	if fa == fb {
		t.Error("ambiguous canonical form")
	}
}

func TestExpectedFingerprintIsWhatTheServerHolds(t *testing.T) {
	s := openStore(t)
	secrets := map[string]string{"B": "2", "A": canary}
	if err := s.PutConnection("variables/q", secrets); err != nil {
		t.Fatal(err)
	}
	got, err := s.Fingerprint("variables/q")
	if err != nil {
		t.Fatal(err)
	}
	if want := ExpectedFingerprint(deploySecret, "variables/q", secrets); got != want {
		t.Errorf("Fingerprint = %s, ExpectedFingerprint = %s", got, want)
	}
	if ExpectedFingerprint([]byte("other"), "variables/q", secrets) == got {
		t.Error("another deploy secret, another fingerprint")
	}
	if ExpectedFingerprint(deploySecret, "variables/q", map[string]string{"A": canary, "B": "3"}) == got {
		t.Error("another value, another fingerprint")
	}
	if ExpectedFingerprint(deploySecret, "variables/r", secrets) == got {
		t.Error("another name, another fingerprint")
	}

	// The documented canonical form, written out by hand: a port in another language must reproduce it.
	derived := hmac.New(sha256.New, deploySecret)
	derived.Write([]byte("keelson/fingerprint/v1"))
	message := "10:connection11:variables/q\n" +
		"1:A" + strconv.Itoa(len(canary)) + ":" + canary + "\n" +
		"1:B1:2\n"
	manual := hmac.New(sha256.New, derived.Sum(nil))
	manual.Write([]byte(message))
	if hex.EncodeToString(manual.Sum(nil)) != got {
		t.Error("the documented canonical form does not give the fingerprint")
	}
}

func use(connection string, env map[string]string) model.Use {
	return model.Use{Connection: connection, Env: model.UseEnv{Map: env}}
}

func secret(v string) Value { return NewValue(v, Scope{}, time.Time{}) }

func reveal(m map[string]Value) map[string]string {
	out := map[string]string{}
	for k, v := range m {
		out[k] = v.Reveal()
	}
	return out
}

func TestFieldsUseTheDefaultNamesOfTheTypeAndTheOverridesOfTheUse(t *testing.T) {
	secrets := map[string]Value{"token": secret(canary)}
	plain := map[string]string{"chat_id": "-100"}

	got, err := Fields(use("telegram/ops", nil), plain, secrets)
	if err != nil {
		t.Fatal(err)
	}
	if want := map[string]string{"TELEGRAM_BOT_TOKEN": canary, "TELEGRAM_CHAT_ID": "-100"}; !maps.Equal(reveal(got), want) {
		t.Errorf("defaults: %v", reveal(got))
	}
	got, err = Fields(use("telegram/ops", map[string]string{"token": "BOT", "chat_id": "CHAT"}), plain, secrets)
	if err != nil {
		t.Fatal(err)
	}
	if want := map[string]string{"BOT": canary, "CHAT": "-100"}; !maps.Equal(reveal(got), want) {
		t.Errorf("renamed: %v", reveal(got))
	}
	// Only what the use names, when it names a field with no default (the optional api_url has one; heartbeat's url none).
	got, err = Fields(use("heartbeat/hc", map[string]string{"url": "PING_URL"}), map[string]string{"url": "https://x", "every": "5m"}, nil)
	if err != nil || !maps.Equal(reveal(got), map[string]string{"PING_URL": "https://x"}) {
		t.Errorf("heartbeat: %v, %v", reveal(got), err)
	}
	// The secret stays a Value, the plain field is not one.
	if strings.Contains(sprintAll(got)+sprintAll(secrets), canary) {
		t.Error("Fields leaks through fmt")
	}
}

func TestFieldsOfS3MixSecretAndPlainFields(t *testing.T) {
	got, err := Fields(use("s3/backups", nil),
		map[string]string{"bucket": "b", "access_key_id": "AKIA", "endpoint": "https://s3.example.com"},
		map[string]Value{"secret_access_key": secret(canary)})
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"S3_BUCKET": "b", "S3_ACCESS_KEY": "AKIA", "S3_ENDPOINT": "https://s3.example.com", "S3_SECRET_KEY": canary}
	if !maps.Equal(reveal(got), want) {
		t.Errorf("%v", reveal(got))
	}
}

func TestFieldsOfAVariablesConnectionAreAllItsKeys(t *testing.T) {
	secrets := map[string]Value{"QUEUE_TOKEN": secret(canary), "QUEUE_URL": secret("amqp://x")}
	plain := map[string]string{"QUEUE_REGION": "eu"}
	got, err := Fields(use("variables/queue", nil), plain, secrets)
	if err != nil {
		t.Fatal(err)
	}
	if want := map[string]string{"QUEUE_TOKEN": canary, "QUEUE_URL": "amqp://x", "QUEUE_REGION": "eu"}; !maps.Equal(reveal(got), want) {
		t.Errorf("%v", reveal(got))
	}
	got, err = Fields(use("variables/queue", map[string]string{"QUEUE_URL": "BROKER"}), plain, secrets)
	if err != nil {
		t.Fatal(err)
	}
	if _, old := got["QUEUE_URL"]; got["BROKER"].Reveal() != "amqp://x" || old || len(got) != 3 {
		t.Errorf("renamed: %v", reveal(got))
	}
	if _, err := Fields(use("variables/queue", map[string]string{"QUEUE_URL": "QUEUE_TOKEN"}), plain, secrets); err == nil {
		t.Error("two keys under one name is refused, not resolved by order")
	}
	if _, err := Fields(use("variables/queue", map[string]string{"NOPE": "X"}), plain, secrets); err == nil {
		t.Error("renaming a key the connection does not have is refused")
	}
}

func TestFieldsOfATokenNeedTheNameOfItsVariable(t *testing.T) {
	secrets := map[string]Value{TokenField: secret(canary)}
	got, err := Fields(use("token/npm", map[string]string{"value": "NPM_TOKEN"}), nil, secrets)
	if err != nil || !maps.Equal(reveal(got), map[string]string{"NPM_TOKEN": canary}) {
		t.Errorf("%v, %v", reveal(got), err)
	}
	if _, err := Fields(use("token/npm", nil), nil, secrets); err == nil {
		t.Error("a token has no default variable")
	}
	if _, err := Fields(use("token/npm", map[string]string{"value": "X"}), nil, nil); err == nil {
		t.Error("a token that was never written")
	}
}

func TestFieldsRefuseWhatCannotBeBuilt(t *testing.T) {
	secrets := map[string]Value{"token": secret(canary)}
	cases := map[string]struct {
		use   model.Use
		plain map[string]string
		sec   map[string]Value
	}{
		"a required secret that is missing": {use("telegram/ops", nil), map[string]string{"chat_id": "1"}, nil},
		"a required field that is missing":  {use("telegram/ops", nil), nil, secrets},
		"a field the type does not have":    {use("telegram/ops", map[string]string{"nope": "X"}), map[string]string{"chat_id": "1"}, secrets},
		"two fields on one variable":        {use("telegram/ops", map[string]string{"token": "X", "chat_id": "X"}), map[string]string{"chat_id": "1"}, secrets},
		"a bad connection name":             {use("telegram", nil), nil, secrets},
		"an unknown type":                   {use("nope/x", nil), nil, secrets},
	}
	for name, c := range cases {
		_, err := Fields(c.use, c.plain, c.sec)
		if err == nil {
			t.Errorf("%s: must be an error", name)
		} else if strings.Contains(err.Error(), canary) {
			t.Errorf("%s: the error contains a value: %v", name, err)
		}
	}
}
