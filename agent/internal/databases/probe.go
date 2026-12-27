package databases

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// probePrefix is where a test of a bucket writes, in the connection's own prefix: no backup has a key there.
const probePrefix = "keelson-test/"

// TestDestination does with an s3 connection all that backups do: it writes a small object, reads it back, finds it in the
// listing and deletes it. The answer is a class of failure; the text of the error is for the agent's log.
func (s *Service) TestDestination(ctx context.Context, connection string) apitypes.ConnectionTestResult {
	if err := s.tryDestination(ctx, connection); err != nil {
		s.log.Warn("connection test failed", "connection", connection, "err", err)
		return apitypes.ConnectionTestResult{Reason: destinationFailure(err)}
	}
	return apitypes.ConnectionTestResult{OK: true}
}

func (s *Service) tryDestination(ctx context.Context, connection string) (err error) {
	dest, err := s.newDest(model.Destination{Connection: connection})
	if err != nil {
		return err
	}
	dir, remove, err := s.stage()
	if err != nil {
		return err
	}
	defer remove()
	key, src, content := probePrefix+store.NewID(), filepath.Join(dir, "test"), []byte("Keelson wrote this to test the bucket. It can be deleted.\n")
	if err := os.WriteFile(src, content, 0o600); err != nil {
		return err
	}
	// The object may exist even when writing it reports a failure. The old backups are deleted with the same right.
	defer func() {
		dctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		if derr := dest.Delete(dctx, key); derr != nil && err == nil {
			err = fmt.Errorf("delete the test object: %w", derr)
		}
	}()
	if err := dest.Put(ctx, key, src); err != nil {
		return fmt.Errorf("write a test object: %w", err)
	}
	r, err := dest.Open(ctx, key)
	if err != nil {
		return fmt.Errorf("read the test object: %w", err)
	}
	defer r.Close()
	if got, err := io.ReadAll(io.LimitReader(r, 1024)); err != nil || !bytes.Equal(got, content) {
		return errors.Join(errors.New("the test object read back is not the one written"), err)
	}
	if objects, err := dest.List(ctx, probePrefix); err != nil {
		return fmt.Errorf("list the test object: %w", err)
	} else if len(objects) == 0 {
		return errors.New("the test object is not in the listing")
	}
	return nil
}

// destinationFailure names why a bucket could not be used.
func destinationFailure(err error) apitypes.ProbeFailure {
	var status *s3StatusError
	var dns *net.DNSError
	var timeout interface{ Timeout() bool }
	switch {
	case errors.As(err, &status):
		switch status.status {
		case http.StatusBadRequest, http.StatusUnauthorized, http.StatusForbidden: // a key of the wrong form is a 400
			return apitypes.ProbeRejected
		case http.StatusNotFound:
			return apitypes.ProbeMissing
		}
	case errors.Is(err, context.DeadlineExceeded) || errors.As(err, &timeout) && timeout.Timeout():
		return apitypes.ProbeTimeout
	case errors.Is(err, syscall.ECONNREFUSED) || errors.As(err, &dns):
		return apitypes.ProbeRefused
	}
	return apitypes.ProbeOther
}
