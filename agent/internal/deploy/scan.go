package deploy

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/imagescan"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// The scan step judges the image of a deployment by its known vulnerabilities (run.vulnerabilities), once it is on this
// server and before anything runs or changes. It refuses a version that is on its way in, never one that goes back: a
// rollback and the image that serves already are let through.

const (
	// scanTimeout bounds the step: the wait for the scanner, its database and the scan itself.
	scanTimeout = 30 * time.Minute
	// maxListed is how many vulnerabilities that refuse an image the log names.
	maxListed = 20
	// refusedByGate starts the error of a deployment whose image was checked and refused (see neverRan).
	refusedByGate = "refused by run.vulnerabilities.block"
)

// ImageScanner finds the known vulnerabilities of an image of the engine (*imagescan.Scanner).
type ImageScanner interface {
	Check(ctx context.Context, imageID, name string) (imagescan.Report, error)
}

// gateOf is what the service refuses its images by, nil when it refuses none.
func gateOf(in Instance) *model.Vulnerabilities {
	if c := in.Container(); c != nil && c.Run != nil && c.Run.Vulnerabilities != nil && c.Run.Vulnerabilities.Block != "" {
		return c.Run.Vulnerabilities
	}
	return nil
}

// AcceptsVulnerability says the file of a service accepts the vulnerability id today (run.vulnerabilities.ignore).
func (e *Engine) AcceptsVulnerability(ref model.Ref, id string) bool {
	in, err := e.instance(e.base, ref)
	if err != nil {
		return false
	}
	c := in.Container()
	if c == nil || c.Run == nil {
		return false
	}
	a := c.Run.Vulnerabilities.Acceptance(id)
	return a != nil && a.Holds(e.now())
}

// scanGate runs the scan step of the deployment; an error ends the deployment.
func (e *Engine) scanGate(ctx context.Context, r *Run) error {
	gate := gateOf(r.Instance)
	switch {
	case gate == nil:
		e.skip(r, store.StepScan, "")
		return nil
	case r.Rollback:
		e.skip(r, store.StepScan, "a rollback is never refused")
		return nil
	}
	// The end of the agent cuts a scan short: nothing has changed yet.
	sctx, cancel := context.WithTimeout(e.buildContext(ctx), scanTimeout)
	defer cancel()
	e.begin(r, store.StepScan)

	rep, serving, err := e.checkImage(sctx, r)
	// A cancellation is not a scan that could not be made: on_error does not let it through.
	if stop := errors.Join(ctx.Err(), e.base.Err()); stop != nil {
		err = fmt.Errorf("the scan was interrupted: %w", stop)
		e.end(r, store.StepFailed, err.Error())
		return err
	}
	switch {
	case serving:
		e.end(r, store.StepSkipped, "this image serves already")
		return nil
	case err == nil:
		if err = e.judge(r, gate, rep); err != nil {
			e.end(r, store.StepFailed, err.Error())
			return err
		}
		e.end(r, store.StepDone, "")
		return nil
	}
	if errors.Is(sctx.Err(), context.DeadlineExceeded) {
		err = fmt.Errorf("the scan did not end within %s", model.FormatDuration(scanTimeout))
	}
	if gate.OnError == model.OnErrorAllow {
		r.Log.Warn("the image could not be checked for vulnerabilities: %v. It is deployed unchecked (run.vulnerabilities.on_error: allow)", err)
		e.end(r, store.StepSkipped, clip("not checked: "+err.Error()))
		return nil
	}
	err = fmt.Errorf("the vulnerability gate could not be judged: %w (fix that and deploy again, or set run.vulnerabilities.on_error: allow)", err)
	r.Log.Error("%v", err)
	e.end(r, store.StepFailed, err.Error())
	return err
}

// checkImage finds the vulnerabilities of the image of the deployment; serving says it is the image that runs already,
// which is not scanned: refusing it would keep nothing out.
func (e *Engine) checkImage(ctx context.Context, r *Run) (rep imagescan.Report, serving bool, err error) {
	id, err := e.eng.ImageID(ctx, r.Version)
	if err != nil {
		return rep, false, fmt.Errorf("look for the image: %w", err)
	}
	if sv, err := r.a.Serving(ctx, r.Instance); err == nil && sv.Present {
		if det, err := e.eng.Inspect(ctx, sv.Container); err == nil && det.ImageID == id {
			return rep, true, nil
		}
	}
	if e.o.Scanner == nil {
		return rep, false, errors.New("this agent has no image scanner")
	}
	r.Log.Info("looking for known vulnerabilities in %s", r.Version)
	rep, err = e.o.Scanner.Check(ctx, id, r.Version)
	return rep, false, err
}

// judge logs what the scan found and refuses the image when a vulnerability of the severity the service blocks, or worse,
// has a newer version of its package that fixes it and is not accepted.
func (e *Engine) judge(r *Run, gate *model.Vulnerabilities, rep imagescan.Report) error {
	count := func(s imagescan.Severity) string {
		return fmt.Sprintf("%d %s (%d with a fix)", rep.Found[s], s, rep.Fixable[s])
	}
	others := rep.Found[imagescan.Medium] + rep.Found[imagescan.Low] + rep.Found[imagescan.Unknown]
	r.Log.Info("known vulnerabilities: %s, %s, %d others (database of %s)", count(imagescan.Critical), count(imagescan.High), others, rep.DatabaseAt.UTC().Format(time.DateOnly))

	levels, worse := []imagescan.Severity{imagescan.Critical}, "critical"
	if gate.Block == model.BlockHigh {
		levels, worse = append(levels, imagescan.High), "high or critical"
	}
	now := e.now()
	var blocking []imagescan.Finding
	listed := map[imagescan.Severity]int{}
	accepted, expired := map[string]bool{}, map[string]bool{}
	for _, f := range rep.Findings {
		if f.Fixed == "" || !slices.Contains(levels, f.Severity) {
			continue
		}
		listed[f.Severity]++
		if a := gate.Acceptance(f.ID); a != nil {
			if a.Holds(now) {
				accepted[f.ID] = true
				continue
			}
			if !expired[f.ID] {
				expired[f.ID] = true
				r.Log.Warn("%s was accepted until %s: it counts again", f.ID, a.Until)
			}
		}
		blocking = append(blocking, f)
	}
	// A report keeps the worst findings only: what it counts beyond them cannot be matched with what is accepted.
	unlisted := 0
	for _, s := range levels {
		unlisted += rep.Fixable[s] - listed[s]
	}
	if len(accepted) > 0 {
		r.Log.Info("%s accepted in the file and not counted", plural(len(accepted), "fixable vulnerability id"))
	}
	n := len(blocking) + unlisted
	if n == 0 {
		return nil
	}
	var ids []string
	for i, f := range blocking {
		if i < maxListed {
			r.Log.Error("%s (%s) in %s %s: fixed in %s", f.ID, f.Severity, f.Package, f.Installed, f.Fixed)
		}
		if len(ids) < 3 && !slices.Contains(ids, f.ID) {
			ids = append(ids, f.ID)
		}
	}
	if more := n - min(len(blocking), maxListed); more > 0 {
		r.Log.Error("and %d more that are not listed here", more)
	}
	named := ""
	if len(ids) > 0 {
		named = " (" + strings.Join(ids, ", ")
		if n > len(ids) {
			named += ", ..."
		}
		named += ")"
	}
	vulns := "vulnerabilities"
	if n == 1 {
		vulns = "vulnerability"
	}
	return fmt.Errorf(refusedByGate+": %d fixable %s %s in the image%s: update it, or accept them in run.vulnerabilities.ignore", n, worse, vulns, named)
}
