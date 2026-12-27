package api

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/databases"
	"github.com/0x2u/keelson/agent/internal/imagewatch"
	"github.com/0x2u/keelson/agent/internal/jobs"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/platformdb"
	"github.com/0x2u/keelson/agent/internal/store"
)

func (s *Server) databaseRoutes(h map[string]http.HandlerFunc) {
	h["GET /v2/services/{ref}/runs"] = s.listRuns
	h["POST /v2/services/{ref}/runs"] = s.runJob
	h["GET /v2/services/{ref}/backups"] = s.listBackups
	h["GET /v2/services/{ref}/live"] = s.liveDatabase
	h["GET /v2/services/{ref}/explore"] = s.exploreDatabase
	h["POST /v2/services/{ref}/explore/rows"] = s.exploreRows
	h["POST /v2/services/{ref}/backups"] = s.backupDatabase
	h["POST /v2/services/{ref}/restore"] = s.restoreDatabase
	h["POST /v2/services/{ref}/restore-test"] = s.restoreTest
	h["GET /v2/services/{ref}/restore-tests"] = s.listRestoreTests
	h["POST /v2/services/{ref}/verify-key"] = s.verifyKey
	h["POST /v2/services/{ref}/clone"] = s.cloneDatabase
	h["POST /v2/services/{ref}/rotate-password"] = s.rotatePassword
	h["GET /v2/server/postgres"] = s.postgresStatus
	h["POST /v2/server/postgres/update"] = s.updatePostgres
	h["GET /v2/server/mysql"] = s.mysqlStatus
	h["POST /v2/server/mysql/update"] = s.updateMySQL
	h["POST /v2/server/postgres/upgrade"] = s.upgradePostgres
	h["POST /v2/server/postgres/revert"] = s.revertPostgres
	h["DELETE /v2/server/postgres/previous"] = s.dropPreviousPostgres
	h["GET /v2/proofs"] = s.listProofs
}

func (s *Server) listRuns(w http.ResponseWriter, r *http.Request) {
	if s.d.Jobs == nil {
		unavailable(w, "the scheduler")
		return
	}
	cursor, limit, ok := pageArgs(w, r)
	if !ok {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	in, ok := s.serviceOf(w, r, c)
	if !ok {
		return
	}
	page, err := s.d.Jobs.Runs(c, in.Ref, cursor, limit)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, convPage(page, jobRunOf))
}

// run starts a job now, whatever its schedule, and answers its record.
func (s *Server) run(w http.ResponseWriter, r *http.Request, note string) {
	if s.d.Jobs == nil {
		unavailable(w, "the scheduler")
		return
	}
	ref, ok := refOf(w, r)
	if !ok {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	id, _, err := s.d.Jobs.Run(c, ref, jobs.TriggerManual)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	run, err := s.d.Store.GetJobRun(c, id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	noteAudit(r, serviceNote(ref.String(), note))
	writeJSON(w, r, http.StatusAccepted, jobRunOf(run))
}

// serviceNote is the detail of an entry about a service, with the note the caller gave.
func serviceNote(ref, note string) string {
	if note == "" {
		return ref
	}
	return ref + ": " + note
}

func (s *Server) runJob(w http.ResponseWriter, r *http.Request) {
	var q apitypes.RunRequest
	if !decode(w, r, &q, false) {
		return
	}
	s.run(w, r, q.Note)
}

func (s *Server) backupDatabase(w http.ResponseWriter, r *http.Request) {
	var q apitypes.BackupRequest
	if !decode(w, r, &q, false) {
		return
	}
	s.run(w, r, q.Note)
}

func (s *Server) listBackups(w http.ResponseWriter, r *http.Request) {
	if s.d.Databases == nil {
		unavailable(w, "the backup service")
		return
	}
	cursor, limit, ok := pageArgs(w, r)
	if !ok {
		return
	}
	ref, ok := refOf(w, r)
	if !ok {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	list, err := s.d.Databases.Backups(c, ref)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	all := make([]apitypes.Backup, 0, len(list))
	for _, b := range list {
		all = append(all, backupOf(b))
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].CreatedAt.After(all[j].CreatedAt) })
	page, err := pageNewest(all, func(b apitypes.Backup) (time.Time, string) { return b.CreatedAt, b.Key }, cursor, limit)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, page)
}

func (s *Server) liveDatabase(w http.ResponseWriter, r *http.Request) {
	if s.d.Databases == nil {
		unavailable(w, "the backup service")
		return
	}
	ref, ok := refOf(w, r)
	if !ok {
		return
	}
	c, cancel := contextWithTimeout(r, probeTimeout)
	defer cancel()
	live, err := s.d.Databases.Live(c, ref)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, apitypes.Live{ServerVersion: live.ServerVersion, SizeBytes: live.SizeBytes, ClientImage: live.ClientImage, Files: live.Files})
}

// exploreDatabase describes a database and its tables, read in a read-only session.
func (s *Server) exploreDatabase(w http.ResponseWriter, r *http.Request) {
	if s.d.Databases == nil {
		unavailable(w, "the backup service")
		return
	}
	ref, ok := refOf(w, r)
	if !ok {
		return
	}
	c, cancel := contextWithTimeout(r, probeTimeout)
	defer cancel()
	out, err := s.d.Databases.Explore(c, ref)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, out)
}

// exploreRows reads one page of a table. It is a signed request, so that only the dashboard (and whoever holds the deploy
// secret) reads data, and it is written to the audit log with the table, the filter's column and whether hidden columns
// were revealed: never the filter's value, which may be a person's address.
func (s *Server) exploreRows(w http.ResponseWriter, r *http.Request) {
	if s.d.Databases == nil {
		unavailable(w, "the backup service")
		return
	}
	ref, ok := refOf(w, r)
	if !ok {
		return
	}
	var q apitypes.ExploreRowsRequest
	if !decode(w, r, &q, true) {
		return
	}
	c, cancel := contextWithTimeout(r, probeTimeout)
	defer cancel()
	out, err := s.d.Databases.ExploreRows(c, ref, q)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	detail := ref.String() + " " + out.Schema + "." + out.Table
	if q.Filter != nil {
		detail += " where " + q.Filter.Column + " " + string(q.Filter.Op)
	}
	if q.Reveal {
		detail += ", hidden columns revealed"
	}
	noteAudit(r, detail)
	writeJSON(w, r, http.StatusOK, out)
}

// probeTimeout bounds a request that starts a throwaway container to ask a database.
const probeTimeout = 60 * time.Second

func (s *Server) restoreDatabase(w http.ResponseWriter, r *http.Request) {
	if s.d.Databases == nil {
		unavailable(w, "the backup service")
		return
	}
	ref, ok := refOf(w, r)
	if !ok {
		return
	}
	var q apitypes.RestoreRequest
	if !decode(w, r, &q, true) {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	// The identity lives in this call: it is neither logged, audited nor echoed.
	started, err := s.d.Databases.Restore(c, databases.RestoreRequest{Database: ref, Backup: q.Backup, Identity: q.Identity, Target: q.Target, Overwrite: q.Overwrite, Confirm: q.Confirm})
	if err != nil {
		s.fail(w, r, err)
		return
	}
	noteAudit(r, serviceNote(ref.String(), "into "+started.Target))
	writeJSON(w, r, http.StatusAccepted, apitypes.RestoreStarted{RunID: started.RunID, Target: started.Target})
}

func (s *Server) restoreTest(w http.ResponseWriter, r *http.Request) {
	if s.d.Databases == nil {
		unavailable(w, "the backup service")
		return
	}
	ref, ok := refOf(w, r)
	if !ok {
		return
	}
	var q apitypes.RestoreTestRequest
	if !decode(w, r, &q, true) {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	t, err := s.d.Databases.StartRestoreTest(c, databases.RestoreTestRequest{Database: ref, Backup: q.Backup, Identity: q.Identity})
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusAccepted, apitypes.RestoreTestStarted{TestID: t.ID, Backup: t.Backup})
}

func (s *Server) listRestoreTests(w http.ResponseWriter, r *http.Request) {
	if s.d.Databases == nil {
		unavailable(w, "the backup service")
		return
	}
	cursor, limit, ok := pageArgs(w, r)
	if !ok {
		return
	}
	ref, ok := refOf(w, r)
	if !ok {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	// The store keeps only the newest few tests of a database: they are all read and paged here.
	list, err := s.d.Databases.RestoreTests(c, ref, apitypes.MaxPageSize)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	page, err := pageNewest(list, func(t store.RestoreTest) (time.Time, string) { return t.StartedAt, t.ID }, cursor, limit)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, page)
}

func (s *Server) verifyKey(w http.ResponseWriter, r *http.Request) {
	if s.d.Databases == nil {
		unavailable(w, "the backup service")
		return
	}
	ref, ok := refOf(w, r)
	if !ok {
		return
	}
	var q apitypes.VerifyKeyRequest
	if !decode(w, r, &q, true) {
		return
	}
	c, cancel := contextWithTimeout(r, probeTimeout)
	defer cancel()
	check, err := s.d.Databases.VerifyKey(c, ref, q.Identity, q.Backup)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	noteAudit(r, ref.String())
	writeJSON(w, r, http.StatusOK, keyCheckOf(check))
}

func (s *Server) cloneDatabase(w http.ResponseWriter, r *http.Request) {
	if s.d.Clone == nil {
		unavailable(w, "cloning a database")
		return
	}
	ref, ok := refOf(w, r)
	if !ok {
		return
	}
	var q apitypes.CloneRequest
	if !decode(w, r, &q, true) {
		return
	}
	if !q.From.Valid() {
		writeError(w, apitypes.CodeInvalid, "from must name a database service")
		return
	}
	if q.Confirm != ref.String() {
		writeError(w, apitypes.CodeConflict, "confirm must be the reference of the database that is overwritten: "+ref.String())
		return
	}
	c, cancel := contextWithTimeout(r, probeTimeout)
	defer cancel()
	id, err := s.d.Clone(c, ref, q)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	run, err := s.d.Store.GetJobRun(c, id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	noteAudit(r, ref.String()+" from "+q.From.String())
	writeJSON(w, r, http.StatusAccepted, jobRunOf(run))
}

func (s *Server) rotatePassword(w http.ResponseWriter, r *http.Request) {
	ref, ok := refOf(w, r)
	if !ok {
		return
	}
	var rotate func(context.Context, model.Ref) error
	switch {
	case s.d.MySQL != nil && s.d.MySQL.Manages(ref):
		rotate = s.d.MySQL.RotatePassword
	case s.d.Postgres != nil:
		rotate = s.d.Postgres.RotatePassword
	default:
		unavailable(w, "the managed PostgreSQL")
		return
	}
	var q apitypes.RotatePasswordRequest
	if !decode(w, r, &q, true) {
		return
	}
	if q.Confirm != ref.String() {
		writeError(w, apitypes.CodeConflict, "confirm must be the reference of the database: "+ref.String())
		return
	}
	c, cancel := contextWithTimeout(r, probeTimeout)
	defer cancel()
	if err := rotate(c, ref); err != nil {
		s.fail(w, r, err)
		return
	}
	snap, err := s.snapshot(c, ref.Project)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out := apitypes.RotatePasswordResult{Stale: []model.Ref{}}
	for _, in := range snap.insts {
		if in.Ref.Env == ref.Env && in.Ref != ref && usesDatabase(in, ref.Service) {
			out.Stale = append(out.Stale, in.Ref)
		}
	}
	writeJSON(w, r, http.StatusOK, out)
}

// usesDatabase says a service takes the URL of the database service db of its project: through its own `uses`, its
// environment's or its project's.
func usesDatabase(in model.Instance, db string) bool {
	for _, list := range [][]model.Use{in.Service.Common().Uses, in.Env.Uses, in.Project.Uses} {
		for _, u := range list {
			if u.Database == db {
				return true
			}
		}
	}
	return false
}

func (s *Server) postgresStatus(w http.ResponseWriter, r *http.Request) {
	if s.d.Postgres == nil {
		unavailable(w, "the managed PostgreSQL")
		return
	}
	c, cancel := contextWithTimeout(r, probeTimeout)
	defer cancel()
	st, err := s.d.Postgres.Status(c)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, s.postgresOf(st))
}

// postgresTimeout bounds a change of the instance that is waited for: it stops, and starts on other data.
const postgresTimeout = 3 * time.Minute

// changePostgres does something to the instance, then answers its status.
func (s *Server) changePostgres(w http.ResponseWriter, r *http.Request, status int, note string, change func(context.Context) error) {
	c, cancel := contextWithTimeout(r, postgresTimeout)
	defer cancel()
	if err := change(c); err != nil {
		s.fail(w, r, err)
		return
	}
	noteAudit(r, note)
	st, err := s.d.Postgres.Status(c)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, status, s.postgresOf(st))
}

func (s *Server) updatePostgres(w http.ResponseWriter, r *http.Request) {
	if s.d.Postgres == nil {
		unavailable(w, "the managed PostgreSQL")
		return
	}
	s.changePostgres(w, r, http.StatusAccepted, "", s.d.Postgres.StartUpdate)
}

func (s *Server) mysqlStatus(w http.ResponseWriter, r *http.Request) {
	s.answerMySQL(w, r, http.StatusOK, nil)
}

func (s *Server) updateMySQL(w http.ResponseWriter, r *http.Request) {
	s.answerMySQL(w, r, http.StatusAccepted, func(c context.Context) error { return s.d.MySQL.StartUpdate(c) })
}

// answerMySQL answers the status of the managed MySQL, once change is done when there is one.
func (s *Server) answerMySQL(w http.ResponseWriter, r *http.Request, status int, change func(context.Context) error) {
	if s.d.MySQL == nil {
		unavailable(w, "the managed MySQL")
		return
	}
	c, cancel := contextWithTimeout(r, probeTimeout)
	defer cancel()
	if change != nil {
		if err := change(c); err != nil {
			s.fail(w, r, err)
			return
		}
		noteAudit(r, "")
	}
	st, err := s.d.MySQL.Status(c)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, status, s.mysqlOf(st))
}

// updateAvailable says the registry has another image than the one a managed database server runs, for its tag.
func (s *Server) updateAvailable(st platformdb.Status) bool {
	if s.d.ImageUpdates == nil || st.ImageID == "" {
		return false
	}
	id := strings.TrimPrefix(st.ImageID, "sha256:")
	return slices.ContainsFunc(s.d.ImageUpdates.State().Images, func(im imagewatch.Image) bool { return im.ID == id && im.Name == st.Image && im.Rebuilt })
}

func (s *Server) upgradePostgres(w http.ResponseWriter, r *http.Request) {
	if s.d.Postgres == nil {
		unavailable(w, "the managed PostgreSQL")
		return
	}
	var q apitypes.PostgresUpgradeRequest
	if !decode(w, r, &q, true) {
		return
	}
	note := fmt.Sprintf("to %d", q.Version)
	if q.TryOnly {
		note += ", trial only"
	}
	s.changePostgres(w, r, http.StatusAccepted, note, func(c context.Context) error { return s.d.Postgres.StartUpgrade(c, q.Version, q.TryOnly) })
}

func (s *Server) revertPostgres(w http.ResponseWriter, r *http.Request) {
	if s.d.Postgres == nil {
		unavailable(w, "the managed PostgreSQL")
		return
	}
	var q apitypes.PostgresRevertRequest
	if !decode(w, r, &q, true) {
		return
	}
	s.changePostgres(w, r, http.StatusOK, fmt.Sprintf("to %d", q.Version), func(c context.Context) error { return s.d.Postgres.Revert(c, q.Version) })
}

func (s *Server) dropPreviousPostgres(w http.ResponseWriter, r *http.Request) {
	if s.d.Postgres == nil {
		unavailable(w, "the managed PostgreSQL")
		return
	}
	s.changePostgres(w, r, http.StatusOK, "", s.d.Postgres.DropPrevious)
}

func (s *Server) listProofs(w http.ResponseWriter, r *http.Request) {
	cursor, limit, ok := pageArgs(w, r)
	if !ok {
		return
	}
	c, cancel := reqCtx(r)
	defer cancel()
	list, err := s.d.Store.Proofs(c)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	sort.Slice(list, func(i, j int) bool { return proofKey(list[i]) < proofKey(list[j]) })
	page, err := pageByKey(list, proofKey, cursor, limit)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, page)
}

func proofKey(p store.Proof) string { return p.Kind + "\x00" + p.Ref.String() }
