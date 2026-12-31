package apitypes

import (
	"net/http"
	"reflect"

	"github.com/0x2u/keelson/agent/internal/store"
)

// Auth is the credential an endpoint asks for.
type Auth string

// The credentials of the transport.
const (
	// AuthRead is the bearer token (and the client certificate when mutual TLS is on): reads.
	AuthRead Auth = "read"
	// AuthSigned is the bearer token and an HMAC signature of the request with the deploy secret, with a timestamp and a
	// nonce that cannot be replayed: every write.
	AuthSigned Auth = "signed"
	// AuthPublic asks for no credential: the liveness probe, and enrolment, whose credential is the one-time code in its body.
	AuthPublic Auth = "public"
)

// Endpoint describes one route of the API. A path parameter is written `{name}`; `{ref}` is a service reference
// ("project/service@env", the environment defaulting to production) written as ONE path segment, with its slash escaped as
// %2F.
type Endpoint struct {
	Method string
	// Path starts with Prefix.
	Path string
	Auth Auth
	// Query is the type whose fields are the query parameters; nil for none. Its fields are optional unless the type says
	// otherwise.
	Query reflect.Type
	// Request is the JSON body; nil for none. A GET never has one.
	Request reflect.Type
	// Response is the JSON body of a success; nil for none (204). For a stream it is the type of the data of one frame.
	Response reflect.Type
	// Stream marks a server-sent event stream: the response is `text/event-stream` and Response is the data of one frame.
	Stream bool
	// RawRequest and RawResponse are the media type of a body that is not JSON (Request, Response is then nil for that
	// side).
	RawRequest, RawResponse string
	Summary                 string
}

// Key is "METHOD /path", what identifies an endpoint.
func (e Endpoint) Key() string { return e.Method + " " + e.Path }

func of[T any]() reflect.Type { return reflect.TypeFor[T]() }

func ep(method, path string, auth Auth, summary string) Endpoint {
	return Endpoint{Method: method, Path: Prefix + path, Auth: auth, Summary: summary}
}

func get(path, summary string, resp reflect.Type) Endpoint {
	e := ep(http.MethodGet, path, AuthRead, summary)
	e.Response = resp
	return e
}

func post(path, summary string, req, resp reflect.Type) Endpoint {
	e := ep(http.MethodPost, path, AuthSigned, summary)
	e.Request, e.Response = req, resp
	return e
}

func put(path, summary string, req, resp reflect.Type) Endpoint {
	e := ep(http.MethodPut, path, AuthSigned, summary)
	e.Request, e.Response = req, resp
	return e
}

func patch(path, summary string, req, resp reflect.Type) Endpoint {
	e := ep(http.MethodPatch, path, AuthSigned, summary)
	e.Request, e.Response = req, resp
	return e
}

func del(path, summary string, resp reflect.Type) Endpoint {
	e := ep(http.MethodDelete, path, AuthSigned, summary)
	e.Response = resp
	return e
}

func (e Endpoint) query(t reflect.Type) Endpoint { e.Query = t; return e }

func (e Endpoint) stream() Endpoint { e.Stream = true; return e }

func (e Endpoint) raw(request, response string) Endpoint {
	e.RawRequest, e.RawResponse = request, response
	return e
}

// list is a GET that answers a Page of items, filtered by the query type.
func list[Item, Query any](path, summary string) Endpoint {
	return get(path, summary, of[Page[Item]]()).query(of[Query]())
}

// Common are the types an answer may carry that no endpoint names: the body of a failure.
var Common = []reflect.Type{of[ErrorBody]()}

// Endpoints is the table of the API: every route, with its types. The handlers register exactly these, the TypeScript
// client is generated from them, and a test fails when two share a method and a path.
var Endpoints = []Endpoint{
	// ---- the server
	func() Endpoint {
		e := get("/health", "Liveness probe: the agent runs and answers.", of[Health]())
		e.Auth = AuthPublic
		return e
	}(),
	get("/info", "The agent: name, version, schema, labels, the hash of the server file.", of[ServerInfo]()),
	get("/system", "The machine, the engine, the build capacity and queue, what the agent keeps.", of[System]()),
	get("/system/disk", "The engine's accounting of the disk it uses: images, containers, volumes, build cache.", of[DiskUsage]()),
	get("/system/health", "What the agent can see of the machine's own condition: disk, memory, pending operating system updates, reboot, SSH and firewall settings. Read only.", of[HostHealth]()),
	post("/system/cleanup", "Remove the images Keelson built that nothing needs, among those named, and the engine's build cache. Never a volume. Refused while a build runs.", of[CleanupRequest](), of[CleanupResult]()),
	get("/system/history", "The host's load, memory and disk over time.", of[HostHistory]()).query(of[HostHistoryQuery]()),
	get("/system/image-updates", "The images that run here, what their registries have now (when the server file asks for it) and what the services' update policies do with it.", of[ImageUpdates]()),
	get("/system/images", "The images that run here and how many known vulnerabilities each has, when the server file asks for the scan.", of[ImageScans]()),
	get("/system/images/{id}", "The known vulnerabilities of one image in use, the most severe first.", of[ImageVulnerabilities]()),
	get("/capabilities", "The registry of capabilities (implemented and reserved) and the connection types.", of[Capabilities]()),
	put("/server/dashboard-backup", "Keep a copy of a dashboard's own data: the gzipped database in the body is checked against its sha256, encrypted to the keys of platform.backups and stored in its destinations.", nil, of[DashboardBackup]()).query(of[DashboardBackupParams]()).raw("application/octet-stream", ""),
	get("/server/update", "Whether this server can update its own agent, and how the last update went.", of[AgentUpdate]()),
	put("/server/update", "Replace the agent with the binary in the body: it is kept, checked against its sha256 and installed by the host's updater, with a return to the previous version when the new one does not come up.", nil, of[AgentUpdate]()).query(of[AgentUpdateParams]()).raw("application/octet-stream", ""),
	get("/server/restart", "The restart of the machine that is planned or under way, else how the last one went.", of[ServerRestart]()),
	put("/server/restart", "Restart the machine, now or at a time: the work under way ends, the databases are backed up, the host restarts, and the services that ran before are waited for. It replaces the restart that was planned.", of[ServerRestartRequest](), of[ServerRestart]()),
	del("/server/restart", "Call off the restart that is planned or being prepared.", of[ServerRestart]()),
	get("/server/backups", "The backups of the server itself (its file, its projects, its secrets): the schedule, how the last one went, what the destinations hold.", of[ServerBackups]()),
	post("/server/backups", "Back the server up now: its file, its projects and its secrets, encrypted to the keys of platform.backups.", nil, of[ServerBackupRun]()),
	post("/server/backups/restore", "Read a backup of a server and say what restoring it here changes; with apply, write its configuration and its secrets. Nothing is deployed and no data is touched.", of[ServerRestoreRequest](), of[ServerRestore]()),
	get("/server/recovery-drill", "The recovery drill that runs, else how the last one went: what would come back if this machine was lost.", of[RecoveryDrill]()),
	post("/server/recovery-drill", "Try to bring back, in throwaway places and from the copies that are not on this machine, what it would take with it: its configuration, its databases and volumes, the images it runs. Nothing in place is touched.", of[RecoveryDrillRequest](), of[RecoveryDrill]()),
	get("/server/credentials", "Whether a rotation waits for its confirmation and what one can replace. Never a secret.", of[ServerCredentials]()),
	post("/server/credentials/rotation", "Take new credentials, valid next to the current ones until confirmed; unconfirmed, they expire after 30 minutes.", of[RotationRequest](), of[ServerCredentials]()),
	post("/server/credentials/rotation/{id}/confirm", "Make the new credentials the only ones. Signed with the new deploy secret, over the new client certificate and relay credential when there are any.", nil, of[ServerCredentials]()),
	del("/server/credentials/rotation/{id}", "Drop the new credentials that wait for their confirmation.", of[ServerCredentials]()),
	get("/metrics", "Prometheus metrics of the server.", nil).raw("", "text/plain; version=0.0.4"),
	get("/events", "The server's event stream: what happens to services, deployments, configuration and secrets. Resumes with Last-Event-ID.", of[ServerEvent]()).
		query(of[EventsQuery]()).stream(),
	func() Endpoint {
		e := post("/enroll", "Redeem a one-time enrolment code for the credentials of a dashboard.", of[EnrollRequest](), of[EnrollResponse]())
		e.Auth = AuthPublic
		return e
	}(),

	// ---- projects and configuration
	list[ProjectSummary, PageQuery]("/projects", "The projects of this server."),
	get("/projects/{project}", "One project: source, environments, services, routes, notifications, issues.", of[ProjectView]()),
	get("/projects/{project}/review", "What is missing or risky in the way the project runs: no backup, no health check, a port open to everyone.", of[ProjectReview]()),
	get("/projects/{project}/config", "The project's file, with its hash.", of[ConfigDocument]()),
	put("/projects/{project}/config", "Replace the project's file (or create it without a base_hash); validated, versioned, applied.", of[ConfigPutRequest](), of[ConfigOutcome]()),
	patch("/projects/{project}/config", "Edit the project's file by a list of operations, comments kept.", of[ConfigPatchRequest](), of[ConfigOutcome]()),
	post("/projects/{project}/config/validate", "Check a project file, or edits to it, without saving.", of[ValidateRequest](), of[ValidateResult]()),
	del("/projects/{project}", "Delete the project: stop its services and remove its file, keeping or deleting its volumes.", of[ProjectDeleted]()).query(of[DeleteProjectQuery]()),
	list[ConfigVersion, PageQuery]("/projects/{project}/config/versions", "The history of the project's file, newest first."),
	get("/projects/{project}/config/versions/{id}", "One version of the project's file, with its content.", of[ConfigVersion]()),
	post("/projects/{project}/config/versions/{id}/restore", "Put an older version of the project's file back.", of[ConfigRestoreRequest](), of[ConfigOutcome]()),
	get("/server/config", "The server's file, with its hash.", of[ConfigDocument]()),
	put("/server/config", "Replace the server's file; validated, versioned, applied.", of[ConfigPutRequest](), of[ConfigOutcome]()),
	patch("/server/config", "Edit the server's file by a list of operations, comments kept.", of[ConfigPatchRequest](), of[ConfigOutcome]()),
	post("/server/config/validate", "Check the server file, or edits to it, without saving.", of[ValidateRequest](), of[ValidateResult]()),
	list[ConfigVersion, PageQuery]("/server/config/versions", "The history of the server's file, newest first."),
	get("/server/config/versions/{id}", "One version of the server's file, with its content.", of[ConfigVersion]()),
	post("/server/config/versions/{id}/restore", "Put an older version of the server's file back.", of[ConfigRestoreRequest](), of[ConfigOutcome]()),

	// ---- services
	list[ServiceView, ServicesQuery]("/projects/{project}/services", "The services of a project, one per environment."),
	get("/services/{ref}", "One service of an environment: computed state, what serves, what is stale, its last deployment.", of[ServiceView]()),
	get("/services/{ref}/logs", "The container's log, or that of all the replicas in the order they were written: the tail, then the new lines.", of[LogLine]()).query(of[LogsQuery]()).stream(),
	get("/services/{ref}/logs/search", "Lines of the current log and of every past one, searched together, newest first.", of[LogSearch]()).query(of[LogSearchQuery]()),
	get("/services/{ref}/logs/past", "The logs of the containers that deployments replaced, newest first.", of[PastLogs]()),
	get("/services/{ref}/logs/past/{id}", "Lines of one past log, searched.", of[PastLogLines]()).query(of[PastLogQuery]()),
	get("/services/{ref}/stats", "The recorded resource history of the service.", of[StatsHistory]()).query(of[StatsQuery]()),
	get("/services/{ref}/stats/stream", "Live resource readings of the service's container, or of all its replicas together.", of[StatsSample]()).query(of[StatsStreamQuery]()).stream(),
	get("/services/{ref}/availability", "How much of a window the service was up, and its incidents.", of[store.Availability]()).query(of[AvailabilityQuery]()),
	post("/services/{ref}/actions", "Start, stop or restart the running service.", of[ActionRequest](), of[ServiceView]()),

	// ---- deployments
	list[DeploymentSummary, DeploymentsQuery]("/deployments", "Deployments, newest first, filtered."),
	get("/deployments/{id}", "One deployment with its steps and approval.", of[Deployment]()),
	get("/deployments/{id}/events", "The log of a deployment: replayed from the first line, then followed until it is over.", of[Event]()).
		query(of[DeploymentEventsQuery]()).stream(),
	post("/services/{ref}/deployments", "Deploy a version of the service (a version, tag, digest or commit).", of[DeployRequest](), of[Deployment]()),
	post("/deployments/{id}/cancel", "Cancel a pending or running deployment.", nil, of[Deployment]()),
	post("/deployments/{id}/approve", "Approve a deployment that waits behind a manual gate.", of[ApprovalRequest](), of[Deployment]()),
	post("/deployments/{id}/reject", "Reject a deployment that waits behind a manual gate.", of[ApprovalRequest](), of[Deployment]()),
	post("/deployments/{id}/retry", "Deploy the same version again as a new deployment.", nil, of[Deployment]()),
	post("/services/{ref}/rollback", "Roll the service back to the version it served before its last deployment.", nil, of[Deployment]()),
	post("/services/{ref}/promote", "Deploy to another environment exactly what serves here, with no rebuild.", of[PromoteRequest](), of[Deployment]()),

	// ---- environments
	list[Environment, PageQuery]("/projects/{project}/environments", "The environments of a project: declared, templates and generated instances."),
	put("/projects/{project}/environments/{pr}", "Create the environment of a pull request from its template, or deploy into it.", of[EnvironmentPut](), of[EnvironmentResult]()),
	del("/projects/{project}/environments/{pr}", "Remove the environment of a pull request.", nil),

	// ---- jobs
	list[JobRun, PageQuery]("/services/{ref}/runs", "The runs of a job (or the backups and restores of a database), newest first."),
	post("/services/{ref}/runs", "Run the job now, outside its schedule.", of[RunRequest](), of[JobRun]()),

	// ---- databases
	list[Backup, PageQuery]("/services/{ref}/backups", "The backups at the database's destination, newest first."),
	get("/services/{ref}/live", "What the database server says: version and size.", of[Live]()),
	post("/services/{ref}/backups", "Back the database up now.", of[BackupRequest](), of[JobRun]()),
	post("/services/{ref}/restore", "Restore a backup into a new database, or over the live one with a confirmation.", of[RestoreRequest](), of[RestoreStarted]()),
	post("/services/{ref}/restore-test", "Restore a backup into a scratch database and compare it with the live one.", of[RestoreTestRequest](), of[RestoreTestStarted]()),
	list[store.RestoreTest, RestoreTestsQuery]("/services/{ref}/restore-tests", "The restore tests of a database, newest first."),
	post("/services/{ref}/verify-key", "Prove that an age identity opens a backup.", of[VerifyKeyRequest](), of[KeyCheck]()),
	post("/services/{ref}/clone", "Replace this database's data with a copy of another database's, with a safety backup first.", of[CloneRequest](), of[JobRun]()),
	post("/services/{ref}/rotate-password", "Change the password of a managed database; the services that use it become stale.", of[RotatePasswordRequest](), of[RotatePasswordResult]()),
	get("/services/{ref}/explore", "What the database server says of itself and of its tables, read in a read-only session.", of[DatabaseOverview]()),
	post("/services/{ref}/explore/rows", "One page of the rows of a table, read-only, sensitive columns hidden unless revealed; audited.", of[ExploreRowsRequest](), of[ExploreRows]()),
	get("/server/postgres", "The platform's shared PostgreSQL: its state and its managed databases.", of[PostgresStatus]()),
	post("/server/postgres/update", "Start the shared PostgreSQL on the latest image of its version, once its databases are backed up. They are away for some seconds; if the new image does not start, the old one does.", nil, of[PostgresStatus]()),
	get("/server/mysql", "The platform's shared MySQL: its state and its managed databases.", of[MySQLStatus]()),
	post("/server/mysql/update", "Start the shared MySQL on the latest image of its version, as the shared PostgreSQL.", nil, of[MySQLStatus]()),
	post("/server/postgres/upgrade", "Move the shared PostgreSQL to a newer major version: tried on a copy first, then copied while the databases are away. The old data are kept.", of[PostgresUpgradeRequest](), of[PostgresStatus]()),
	post("/server/postgres/revert", "Run the shared PostgreSQL on the data kept from before its last change of version.", of[PostgresRevertRequest](), of[PostgresStatus]()),
	del("/server/postgres/previous", "Delete the data kept from before the last change of version of the shared PostgreSQL.", of[PostgresStatus]()),
	list[store.Proof, PageQuery]("/proofs", "The latest successful proofs: keys that opened a backup, restore tests, alerts that were delivered."),

	// ---- secrets and connections
	list[SecretInfo, SecretsQuery]("/secrets", "The secrets of a scope: names and dates, never values."),
	put("/secrets", "Set and unset secrets in one scope; the services that use a changed name become stale.", of[SecretsChange](), of[SecretsResult]()),
	del("/secrets", "Delete every secret of a scope.", of[SecretsResult]()).query(of[SecretsQuery]()),
	list[ConnectionView, PageQuery]("/connections", "The connections of this server: non-secret fields, which secrets are set, who uses them."),
	put("/connections/{type}/{name}", "Write the secret fields of a connection (write-only).", of[ConnectionPut](), of[ConnectionView]()),
	del("/connections/{type}/{name}", "Delete the secret half of a connection; refused while a service uses it.", nil),
	get("/connections/{type}/{name}/fingerprint", "A keyed hash of the connection's secrets, to compare servers.", of[ConnectionFingerprint]()),
	post("/connections/{type}/{name}/test", "Test the connection: a telegram, slack_webhook or smtp one sends the test message.", nil, of[ConnectionTestResult]()),

	// ---- routes, proxy, observed
	get("/server/proxy/status", "Whether this server can serve routes: the proxy the agent drives, whether its admin API answers, whether Keelson started the Caddy.", of[ProxyStatus]()),
	post("/server/proxy/enable", "Make this machine ready to serve routes: start a Caddy container the agent owns (ports 80 and 443), add platform.proxy to the server file and wait until the proxy is in sync. Does nothing that is already done.", nil, of[ProxyEnableResult]()),
	get("/server/proxy", "The reverse proxy: routes, drift, the generated configuration.", of[ProxyView]()),
	get("/traffic", "What the proxy served, from its access log: requests, errors and latency per host over time, and the latest 5xx answers.", of[Traffic]()).
		query(of[TrafficQuery]()),
	list[RouteView, PageQuery]("/projects/{project}/routes", "The routes of a project, per environment."),
	list[Observed, PageQuery]("/server/observed", "Containers on the server that Keelson shows and does not manage."),
	post("/server/observed/{container}/adopt", "Write a service from the real state of an observed container and manage that container as it runs.", of[AdoptRequest](), of[AdoptResult]()),

	// ---- notifications, activity
	list[NotificationRecord, PageQuery]("/notifications/history", "The notifications raised, with how their delivery ended, newest first."),
	post("/notifications/server", "Tell this server's channels that another server stopped answering, or answers again.", of[ServerReport](), of[ServerReportResult]()),
	post("/notifications/site", "Tell this server's channels that a site cannot be visited from the internet, or can again.", of[SiteReport](), of[ServerReportResult]()),
	post("/sites/visit", "Visit sites over HTTPS from this server, as a visitor from the internet would. Public addresses only.", of[SiteVisitRequest](), of[SiteVisits]()),
	post("/notifications/test", "Send a test notification on every channel.", nil, of[TestResult]()),
	list[store.AuditEntry, AuditQuery]("/audit", "The audit log: every write the agent acted on, newest first."),
	get("/delivery", "Delivery performance: frequency, failure ratio, restore and lead times.", of[store.Delivery]()).query(of[DeliveryQuery]()),

	// ---- artifacts between servers
	post("/artifacts/export", "Stream an artifact (an image, a version of a static or files service) to the caller.", of[ArtifactParams](), nil).raw("", "application/x-tar"),
	put("/artifacts/import", "Receive an artifact as the raw body and record it as a version of the service.", nil, of[ArtifactResult]()).query(of[ArtifactParams]()).raw("application/x-tar", ""),
}
