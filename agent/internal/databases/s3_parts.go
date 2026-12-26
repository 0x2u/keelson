package databases

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"strconv"
	"time"
)

// abortTimeout bounds the removal of the parts of an upload that failed.
const abortTimeout = 30 * time.Second

// uploadedPart is a part the store has, as the request that ends the upload lists it.
type uploadedPart struct {
	PartNumber int    `xml:"PartNumber"`
	ETag       string `xml:"ETag"`
}

// putParts stores a file larger than one PUT can carry with a multipart upload: each part is hashed, sent and tried again
// on its own, and the object appears once they are all there. The parts of an upload that fails are removed: the store
// bills them and shows them to nobody.
func (c *s3Client) putParts(ctx context.Context, key string, f *os.File, size int64) error {
	object := c.objectKey(key)
	// Better to know before the upload than at its end that the key is taken.
	if head, err := c.request(ctx, http.MethodHead, object, nil, nil, nil, 0, emptySHA256); err == nil {
		head.Body.Close()
		return fmt.Errorf("%w: %s", ErrExists, key)
	}
	c.abortStale(ctx, path.Dir(object)+"/")

	resp, err := c.send(ctx, http.MethodPost, object, url.Values{"uploads": {""}}, nil, bytes.NewReader(nil), 0)
	if err != nil {
		return err
	}
	var started struct {
		UploadID string `xml:"UploadId"`
	}
	if err := decodeXML(resp, &started); err != nil || started.UploadID == "" {
		return fmt.Errorf("s3: start an upload in parts: unreadable answer: %w", err)
	}

	if err := c.sendParts(ctx, object, started.UploadID, f, size); err != nil {
		actx, cancel := context.WithTimeout(context.WithoutCancel(ctx), abortTimeout)
		defer cancel()
		if aerr := c.abort(actx, object, started.UploadID); aerr != nil {
			return fmt.Errorf("%w (and its parts could not be removed from the store, the next upload will try: %w)", err, aerr)
		}
		return err
	}
	return nil
}

// sendParts sends every part of a started upload, then ends it.
func (c *s3Client) sendParts(ctx context.Context, object, id string, f *os.File, size int64) error {
	partSize := max(c.partSize, (size+maxS3Parts-1)/maxS3Parts)
	var parts []uploadedPart
	for from := int64(0); from < size; from += partSize {
		n := len(parts) + 1
		length := min(partSize, size-from)
		query := url.Values{"partNumber": {strconv.Itoa(n)}, "uploadId": {id}}
		resp, err := c.send(ctx, http.MethodPut, object, query, nil, io.NewSectionReader(f, from, length), length)
		if err != nil {
			return fmt.Errorf("part %d: %w", n, err)
		}
		resp.Body.Close()
		etag := resp.Header.Get("ETag")
		if etag == "" {
			return fmt.Errorf("part %d: the store did not name it (no ETag)", n)
		}
		parts = append(parts, uploadedPart{PartNumber: n, ETag: etag})
	}
	return c.complete(ctx, object, id, parts, size)
}

// complete makes the object of the parts. The store may answer 200 and only then fail, which its body says; and an answer
// that was lost makes the next try find the object there, or the upload gone: the object at its full size is then ours,
// since the key was free when the upload started.
func (c *s3Client) complete(ctx context.Context, object, id string, parts []uploadedPart, size int64) error {
	body, err := xml.Marshal(struct {
		XMLName xml.Name       `xml:"CompleteMultipartUpload"`
		Parts   []uploadedPart `xml:"Part"`
	}{Parts: parts})
	if err != nil {
		return err
	}
	for attempt := 1; ; attempt++ {
		var resp *http.Response
		if resp, err = c.send(ctx, http.MethodPost, object, url.Values{"uploadId": {id}}, createOnly, bytes.NewReader(body), int64(len(body))); err == nil {
			err = completed(resp)
		}
		if err == nil {
			return nil
		}
		if attempt >= putAttempts || !retryablePut(err) || ctx.Err() != nil {
			break
		}
	}
	head, herr := c.request(ctx, http.MethodHead, object, nil, nil, nil, 0, emptySHA256)
	if herr != nil {
		return fmt.Errorf("end the upload: %w", err)
	}
	head.Body.Close()
	if head.ContentLength != size {
		return fmt.Errorf("end the upload: %w", err)
	}
	return nil
}

// completed reads the answer to the end of an upload, whose status was sent before the work was done.
func completed(resp *http.Response) error {
	var answer struct {
		XMLName xml.Name
		Code    string `xml:"Code"`
		Message string `xml:"Message"`
	}
	if err := decodeXML(resp, &answer); err != nil {
		return fmt.Errorf("unreadable answer: %w", err)
	}
	if answer.XMLName.Local != "Error" {
		return nil
	}
	err := &s3StatusError{status: http.StatusInternalServerError, msg: fmt.Sprintf("s3 POST: %s: %s", answer.Code, answer.Message)}
	if answer.Code == "PreconditionFailed" || answer.Code == "ConditionalRequestConflict" {
		return fmt.Errorf("%w: %w", ErrExists, err)
	}
	return err
}

func (c *s3Client) abort(ctx context.Context, object, id string) error {
	resp, err := c.request(ctx, http.MethodDelete, object, url.Values{"uploadId": {id}}, nil, nil, 0, emptySHA256)
	if err != nil {
		var se *s3StatusError
		if errors.As(err, &se) && se.status == http.StatusNotFound { // it is gone, which is what is wanted
			return nil
		}
		return err
	}
	return resp.Body.Close()
}

// abortStale removes the parts of the uploads below a prefix that an agent stopped in the middle left behind. A store that
// cannot list them, or does not let this key do it, keeps them: that never costs a backup.
func (c *s3Client) abortStale(ctx context.Context, prefix string) {
	resp, err := c.request(ctx, http.MethodGet, "", url.Values{"uploads": {""}, "prefix": {prefix}}, nil, nil, 0, emptySHA256)
	if err != nil {
		return
	}
	var list struct {
		Uploads []struct {
			Key       string    `xml:"Key"`
			UploadID  string    `xml:"UploadId"`
			Initiated time.Time `xml:"Initiated"`
		} `xml:"Upload"`
	}
	if decodeXML(resp, &list) != nil {
		return
	}
	for _, u := range list.Uploads {
		if !u.Initiated.IsZero() && c.now().Sub(u.Initiated) > staleUpload {
			_ = c.abort(ctx, u.Key, u.UploadID)
		}
	}
}

// decodeXML reads the XML of an answer and closes it.
func decodeXML(resp *http.Response, into any) error {
	defer resp.Body.Close()
	return xml.NewDecoder(resp.Body).Decode(into)
}
