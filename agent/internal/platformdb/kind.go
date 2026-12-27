package platformdb

import (
	"context"
	"slices"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

// Kind is a database server the platform can run: what PostgreSQL and MySQL do not share. The rest of the package is the
// same for both.
type Kind struct {
	// Engine is its name in a project file and in the server's `platform`, and that of its directory under the data
	// directory; Name is its name for a person.
	Engine, Name string
	// Container is the instance's container, and the host a service on a Docker network connects to. Volume holds its data.
	Container, Volume string
	// Port is the one the server listens on inside the container.
	Port int
	// Scheme is that of the URL a service receives.
	Scheme string

	superuser string
	// upgrades says an instance can be moved to another major version (StartUpgrade).
	upgrades bool
	settings func(*model.Server) model.DatabaseServerSettings
	image    func(major int) string
	// User is the role of a database, by the identifier of the database.
	User func(identifier string) string

	// uid is the user the server runs as in its image: the file of the superuser's password is its own.
	uid int
	// data is where the image keeps its data, env and args what it starts with, health what says that it answers over TCP:
	// while an image prepares a new volume, its server only answers on the socket.
	data   string
	env    []string
	args   func(memory int64) []string
	health string

	// The SQL, run as the superuser with the client of the instance's own image. Each can be repeated.
	createRole     func(m *Manager, ctx context.Context, image, superPassword, name, password string) error
	setPassword    func(m *Manager, ctx context.Context, image, superPassword, name, password string) error
	createDatabase func(m *Manager, ctx context.Context, image, superPassword, name string) error
	dropDatabases  func(m *Manager, ctx context.Context, image, superPassword, name string) error
	serverInfo     func(m *Manager, ctx context.Context, image, superPassword string) (version string, size int64, err error)
}

// The labels of the instance, its volume and its throwaway containers. label is how the agent knows them for its own, and
// what keeps another container of the same name from being taken for the instance; specLabel records the settings the
// container was created with, to tell when the file asks for others.
func (k *Kind) label() string      { return "keelson." + k.Engine }
func (k *Kind) specLabel() string  { return k.label() + ".spec" }
func (k *Kind) adminLabel() string { return k.label() + ".admin" }

// asideSuffix ends the name of the container that ran the instance until now, while another takes its place.
const asideSuffix = "-before"

func (k *Kind) aside() string { return k.Container + asideSuffix }

func (k *Kind) imageOf(s model.DatabaseServerSettings) string { return k.image(s.Version) }

// PostgreSQL is the platform's PostgreSQL.
var PostgreSQL = &Kind{
	Engine: "postgres", Name: "PostgreSQL", Container: Container, Volume: Volume, Port: ContainerPort, Scheme: "postgresql",
	superuser: Superuser, upgrades: true,
	settings: (*model.Server).PostgresSettings, image: versionImage, User: func(id string) string { return id },
	uid: postgresUID, data: dataMount, args: serverArgs,
	env: []string{
		"POSTGRES_USER=" + Superuser,
		"POSTGRES_DB=postgres",
		"POSTGRES_PASSWORD_FILE=" + superSecretDir + "/" + superSecretName,
		// From version 18 on the image keeps its data elsewhere by default, and refuses a volume mounted here.
		"PGDATA=" + dataMount,
	},
	health:     "pg_isready -q -h 127.0.0.1 -U " + Superuser + " -d postgres",
	createRole: (*Manager).createRole, setPassword: (*Manager).setPassword,
	createDatabase: (*Manager).createDatabase, dropDatabases: (*Manager).dropDatabases, serverInfo: (*Manager).serverInfo,
}

// serverSpec is a container that serves the data of a volume on the network of the instance.
func (m *Manager) serverSpec(name, image, volume string, memory int64) docker.ContainerSpec {
	return docker.ContainerSpec{
		Name:          name,
		Image:         image,
		Env:           slices.Clone(m.kind.env),
		Cmd:           m.kind.args(memory),
		Binds:         []string{volume + ":" + m.kind.data},
		NetworkMode:   Network,
		RestartPolicy: "unless-stopped",
		StopTimeout:   60,
		LogDriver:     "json-file",
		LogMaxSize:    "10m",
		LogMaxFile:    3,
		Memory:        memory,
		Healthcheck: &docker.Healthcheck{
			Test:     []string{"CMD-SHELL", m.kind.health},
			Interval: 10 * time.Second, Timeout: 5 * time.Second, StartPeriod: 30 * time.Second, Retries: 5,
		},
	}
}

// title is how the instance is named in a sentence.
func (m *Manager) title() string { return "managed " + m.kind.Name }

// isFailure says a line is the one in which a server, or its client, says what was wrong.
func isFailure(line string) bool {
	return strings.HasPrefix(line, "ERROR:") || strings.Contains(line, ": ERROR:  ") || strings.Contains(line, ": error: ") || strings.HasPrefix(line, "ERROR ")
}
