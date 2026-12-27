package api

import (
	"encoding/json"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/databases"
	"github.com/0x2u/keelson/agent/internal/deploy"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/platformdb"
	"github.com/0x2u/keelson/agent/internal/store"
)

// This file is the one place where the types of the packages become the types of the API (with apitypes.SummaryOf, which
// the engine also needs for the events of a deployment). A store struct that apitypes does not name is never put in an
// answer: the shapes can then change on one side without the other noticing.

func deploymentOf(d store.Deployment, approval *store.Approval) apitypes.Deployment {
	out := apitypes.Deployment{
		DeploymentSummary: apitypes.SummaryOf(d), Detail: d.Detail, CommittedAt: utc(d.CommittedAt),
		Steps: make([]apitypes.Step, 0, len(d.Steps)), Approval: approval,
	}
	// A container keeps its roll out in its detail (deploy.Detail); the answer gives it typed, and only once.
	var detail map[string]json.RawMessage
	if json.Unmarshal(d.Detail, &detail) == nil && detail["rollout"] != nil {
		if err := json.Unmarshal(detail["rollout"], &out.Rollout); err == nil {
			delete(detail, "rollout")
			out.Detail, _ = json.Marshal(detail)
		}
	}
	for _, st := range d.Steps {
		out.Steps = append(out.Steps, apitypes.Step{
			Name: apitypes.StepName(st.Name), Status: apitypes.StepStatus(st.Status),
			StartedAt: utc(st.StartedAt), FinishedAt: utc(st.FinishedAt), Detail: st.Detail,
		})
	}
	return out
}

func timeOrNil(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	return &t
}

func utc(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	u := t.UTC()
	return &u
}

func jobRunOf(r store.JobRun) apitypes.JobRun {
	return apitypes.JobRun{
		ID: r.ID, Ref: r.Ref, Trigger: apitypes.JobRunTrigger(r.Trigger), Status: apitypes.JobRunStatus(r.Status),
		Detail: r.Detail, Output: r.Output, StartedAt: r.StartedAt.UTC(), FinishedAt: utc(r.FinishedAt),
	}
}

func configVersionOf(v store.ConfigVersion, content string) apitypes.ConfigVersion {
	return apitypes.ConfigVersion{
		ID: v.ID, Scope: v.Scope, At: v.At.UTC(), Hash: v.Hash, Source: apitypes.ConfigSource(v.Source),
		Actor: v.Actor, Comment: v.Comment, Content: content,
	}
}

// eventOf converts a line of a deployment's log. The lines that hold a failed container's own output (deploy.OutputLevel)
// are shown as plain information: the contract has the three levels of the agent's own words.
func eventOf(e store.Event) apitypes.Event {
	level := apitypes.EventLevel(e.Level)
	switch level {
	case apitypes.LevelInfo, apitypes.LevelWarn, apitypes.LevelError:
	default:
		level = apitypes.LevelInfo
	}
	return apitypes.Event{Seq: e.Seq, Time: e.Time.UTC(), Level: level, Message: e.Message, Step: apitypes.StepName(e.Step)}
}

func serverEventOf(e store.ServerEvent) apitypes.ServerEvent {
	return apitypes.ServerEvent{Seq: e.Seq, Time: e.Time.UTC(), Type: apitypes.EventType(e.Type), Ref: e.Ref, DeploymentID: e.DeploymentID, Data: e.Data}
}

func backupOf(b databases.Backup) apitypes.Backup {
	return apitypes.Backup{Key: b.Key, Name: b.Name, SizeBytes: b.SizeBytes, CreatedAt: b.CreatedAt.UTC(), Kind: apitypes.BackupKind(b.Kind)}
}

func notificationOf(r notify.Record) apitypes.NotificationRecord {
	failed := r.FailedChannels
	if failed == nil {
		failed = []string{}
	}
	return apitypes.NotificationRecord{
		Type: r.Type, Severity: apitypes.Severity(r.Severity), Server: r.Server, Ref: r.Ref, Time: r.Time.UTC(), Title: r.Title,
		Message: r.Message, DeploymentID: r.DeploymentID, Version: r.Version, Status: apitypes.NotificationStatus(r.Status), FailedChannels: failed,
	}
}

func engineOf(i *docker.EngineInfo) *apitypes.EngineInfo {
	return &apitypes.EngineInfo{Name: i.Name, Version: i.Version, OS: i.OS, CPUs: i.CPUs, MemTotal: i.MemTotal, RootDir: i.RootDir,
		Containers: i.Containers, Running: i.Running, Images: i.Images}
}

func diskOf(u *docker.DiskUsage) *apitypes.DiskUsage {
	out := &apitypes.DiskUsage{
		Images:     apitypes.ImagesUsage{Count: u.Images.Count, Unused: u.Images.Unused, Size: u.Images.Size, Reclaimable: u.Images.Reclaimable, Largest: []apitypes.UnusedImage{}},
		Containers: apitypes.ContainersUsage{Count: u.Containers.Count, Size: u.Containers.Size},
		Volumes:    apitypes.VolumesUsage{Count: u.Volumes.Count, Unused: u.Volumes.Unused, Size: u.Volumes.Size},
		BuildCache: apitypes.BuildCacheUsage{Count: u.BuildCache.Count, Size: u.BuildCache.Size, Reclaimable: u.BuildCache.Reclaimable},
	}
	for _, im := range u.Images.Largest {
		tags := im.Tags
		if tags == nil {
			tags = []string{}
		}
		out.Images.Largest = append(out.Images.Largest, apitypes.UnusedImage{ID: im.ID, Tags: tags, Created: time.Unix(im.Created, 0).UTC(), Size: im.Size})
	}
	return out
}

func portsOf(ps []docker.Port) []apitypes.Port {
	out := make([]apitypes.Port, 0, len(ps))
	for _, p := range ps {
		out = append(out, apitypes.Port{IP: p.IP, PrivatePort: int(p.PrivatePort), PublicPort: int(p.PublicPort), Type: p.Type})
	}
	return out
}

func statsOf(st docker.Stats) apitypes.StatsSample {
	return apitypes.StatsSample{Time: st.Time.UTC(), CPUPercent: st.CPUPercent, MemUsage: st.MemUsage, MemLimit: st.MemLimit,
		MemPercent: st.MemPercent, NetRxBytes: st.NetRx, NetTxBytes: st.NetTx, Pids: int(st.PIDs)}
}

func (s *Server) postgresOf(st platformdb.Status) apitypes.PostgresStatus {
	out := apitypes.PostgresStatus{
		Exists: st.Exists, State: st.State, Running: st.Running, Health: st.Health, Container: st.Container, Image: st.Image,
		Major: st.Major, ServerVersion: st.ServerVersion, SizeBytes: st.SizeBytes, Volume: st.Volume, Network: st.Network,
		Host: st.Host, Port: st.Port, MemoryBytes: st.MemoryBytes, SettingsCurrent: st.SettingsCurrent,
		Databases: managedDatabases(st), Newer: st.Newer, UpdateAvailable: s.updateAvailable(st), Update: updateOf(st.Update),
	}
	if u := st.Upgrade; u != nil {
		out.Upgrade = &apitypes.PostgresUpgrade{
			From: u.From, To: u.To, TryOnly: u.TryOnly, Phase: apitypes.PostgresUpgradePhase(u.Phase), Error: u.Error,
			StartedAt: u.StartedAt.UTC(), EndedAt: timeOrNil(u.EndedAt), TrialSeconds: u.TrialSeconds, AwaySeconds: u.AwaySeconds,
		}
	}
	if p := st.Previous; p != nil {
		out.Previous = &apitypes.PostgresPrevious{Version: p.Version, Volume: p.Volume, SizeBytes: p.SizeBytes, LeftAt: p.LeftAt.UTC()}
	}
	return out
}

func (s *Server) mysqlOf(st platformdb.Status) apitypes.MySQLStatus {
	out := apitypes.MySQLStatus{
		Exists: st.Exists, State: st.State, Running: st.Running, Health: st.Health, Container: st.Container, Image: st.Image,
		ServerVersion: st.ServerVersion, SizeBytes: st.SizeBytes, Volume: st.Volume, Network: st.Network,
		Host: st.Host, Port: st.Port, MemoryBytes: st.MemoryBytes, SettingsCurrent: st.SettingsCurrent,
		Databases: managedDatabases(st), UpdateAvailable: s.updateAvailable(st), Update: updateOf(st.Update),
	}
	for i := range out.Databases {
		out.Databases[i].User = platformdb.MySQL.User(out.Databases[i].User)
	}
	return out
}

func managedDatabases(st platformdb.Status) []apitypes.PostgresDatabase {
	out := make([]apitypes.PostgresDatabase, 0, len(st.Databases))
	for _, d := range st.Databases {
		// A database whose reference has no valid identifier has no name inside the instance: the user is the same.
		out = append(out, apitypes.PostgresDatabase{Ref: d.Ref, Database: d.Name, User: d.Name})
	}
	return out
}

func updateOf(u *platformdb.Update) *apitypes.DatabaseServerUpdate {
	if u == nil {
		return nil
	}
	return &apitypes.DatabaseServerUpdate{
		From: u.From, To: u.To, Phase: apitypes.DatabaseServerUpdatePhase(u.Phase), Error: u.Error,
		StartedAt: u.StartedAt.UTC(), EndedAt: timeOrNil(u.EndedAt), AwaySeconds: u.AwaySeconds,
	}
}

func keyCheckOf(c databases.KeyCheck) apitypes.KeyCheck {
	out := apitypes.KeyCheck{OK: c.OK, Reason: apitypes.KeyFailure(c.Reason)}
	if c.OK {
		out.Backup = c.Backup
		if !c.BackupTime.IsZero() {
			t := c.BackupTime.UTC()
			out.BackupTime = &t
		}
	}
	return out
}

// requestOf is the request of a deployment the API asks the engine for.
func requestOf(q apitypes.DeployRequest, actor string) deploy.Request {
	trigger := q.Trigger
	if trigger == "" {
		trigger = "api"
	}
	req := deploy.Request{Version: q.Version, Tag: q.Tag, Digest: q.Digest, SHA: q.Sha, Branch: q.Branch, Trigger: trigger,
		Actor: actor, ChangeID: q.ChangeID, CommittedAt: q.CommittedAt}
	if q.Source != nil {
		req.Source = build.Source{URL: q.Source.URL, Token: q.Source.Token, Public: q.Source.Public}
	}
	return req
}
