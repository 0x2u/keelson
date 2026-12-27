package platformdb

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"time"
)

// record says which data the instance runs on. The settings of the server file only choose the version of a new instance:
// the data of one major version cannot be opened by another, so once they exist they decide.
type record struct {
	// Version is the major version of the data, 0 while nothing is recorded; Volume holds them.
	Version int    `json:"version"`
	Volume  string `json:"volume"`
	// Previous are the data from before the last upgrade, kept until they are deleted.
	Previous *Previous `json:"previous,omitempty"`
	// Pending is a volume an upgrade is filling. The instance does not use it: it goes when the upgrade is over.
	Pending string `json:"pending,omitempty"`
	// Upgrade is the last upgrade, or the one that runs.
	Upgrade *Upgrade `json:"upgrade,omitempty"`
	// Update is the last update to a newer image, or the one that was replacing the container.
	Update *Update `json:"update,omitempty"`
}

// Previous are the data the instance ran on before an upgrade (or before going back on one).
type Previous struct {
	Version   int       `json:"version"`
	Volume    string    `json:"volume"`
	SizeBytes int64     `json:"size_bytes"`
	LeftAt    time.Time `json:"left_at"`
}

func (m *Manager) recordFile() string { return filepath.Join(m.stateDir(), "instance.json") }

// loadRecord reads the record at the start of the agent. One that cannot be read stops the manager from touching the
// instance: a container started on the wrong data would look like an empty server.
func (m *Manager) loadRecord() {
	b, err := os.ReadFile(m.recordFile())
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return
	case err == nil:
		err = json.Unmarshal(b, &m.rec)
	}
	if err != nil {
		m.recErr = fmt.Errorf("read which data the %s runs on (%s): %w", m.title(), m.recordFile(), err)
	}
}

// recorded returns the record with its defaults.
func (m *Manager) recorded() record {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.rec
	if r.Volume == "" {
		r.Volume = m.kind.Volume
	}
	return r
}

// saveRecord changes the record on the disk, then in memory. Only the operation that has its turn calls it.
func (m *Manager) saveRecord(change func(*record)) error {
	r := m.recorded()
	change(&r)
	b, err := json.MarshalIndent(r, "", "  ")
	if err != nil {
		return err
	}
	if err := writeSecret(m.recordFile(), string(b)); err != nil {
		return fmt.Errorf("record which data the %s runs on: %w", m.title(), err)
	}
	m.mu.Lock()
	m.rec = r
	m.mu.Unlock()
	return nil
}

// Major is the major version the instance runs, or the one a new instance would.
func (m *Manager) Major() int {
	if v := m.recorded().Version; v != 0 {
		return v
	}
	return m.settings().Version
}
