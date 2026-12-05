package sqlitesnap

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/explore"
)

// shopFile writes a small shop: customers with a password hash, orders with a blob and a long note, a view.
func shopFile(t *testing.T) string {
	t.Helper()
	file := filepath.Join(t.TempDir(), "shop.sqlite")
	db, err := sql.Open("sqlite", "file:"+file)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, s := range []string{
		`CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT NOT NULL, password_hash TEXT)`,
		`CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), total REAL, note TEXT, receipt BLOB)`,
		`CREATE INDEX orders_customer ON orders(customer_id)`,
		`CREATE VIEW big_orders AS SELECT id, total FROM orders WHERE total > 10`,
		`INSERT INTO customers (email, password_hash) VALUES ('a@x.fr', 'h1'), ('b@x.fr', NULL), ('50%_off@x.fr', 'h3')`,
	} {
		if _, err := db.Exec(s); err != nil {
			t.Fatal(err)
		}
	}
	for i := 1; i <= 12; i++ {
		if _, err := db.Exec(`INSERT INTO orders (customer_id, total, note, receipt) VALUES (?, ?, ?, ?)`, 1+i%2, float64(i)*1.5, strings.Repeat("n", i*300), []byte{0xde, 0xad}); err != nil {
			t.Fatal(err)
		}
	}
	return file
}

func page(t *testing.T, file string, q apitypes.ExploreRowsRequest) apitypes.ExploreRows {
	t.Helper()
	if err := explore.Normalize(&q); err != nil {
		t.Fatal(err)
	}
	out, err := Rows(context.Background(), file, q)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func text(c apitypes.ExploreCell) string {
	if c.Value == nil {
		return ""
	}
	return *c.Value
}

func TestOverviewListsTablesViewsAndIndexes(t *testing.T) {
	file := shopFile(t)
	o, err := Overview(context.Background(), file)
	if err != nil {
		t.Fatal(err)
	}
	if o.Engine != "sqlite" || o.ServerVersion == "" || o.PageSize == 0 || len(o.Tables) != 3 {
		t.Fatalf("overview = %+v", o)
	}
	byName := map[string]apitypes.ExploreTable{}
	for _, tb := range o.Tables {
		byName[tb.Name] = tb
	}
	if r := byName["orders"]; r.Rows != 12 || r.RowCount != apitypes.RowsExact || r.Indexes != 1 || r.Kind != apitypes.TableKindTable {
		t.Errorf("orders = %+v", r)
	}
	if v := byName["big_orders"]; v.Kind != apitypes.TableKindView || v.RowCount != apitypes.RowsUnknown {
		t.Errorf("a view is listed without counting its rows: %+v", v)
	}
}

func TestRowsHideSensitiveColumnsUntilRevealedAndShowBlobsAsSizes(t *testing.T) {
	file := shopFile(t)
	p := page(t, file, apitypes.ExploreRowsRequest{Table: "customers"})
	if len(p.Rows) != 3 || p.More || strings.Join(p.OrderBy, ",") != "id" {
		t.Fatalf("page = %+v", p)
	}
	if !p.Columns[2].Sensitive || !p.Rows[0][2].Hidden || p.Rows[0][2].Value != nil || !p.Rows[1][2].Null {
		t.Fatalf("a hidden column is never read, its NULL still shows: %+v", p.Rows)
	}
	if shown := page(t, file, apitypes.ExploreRowsRequest{Table: "customers", Reveal: true}); text(shown.Rows[0][2]) != "h1" || !shown.Revealed {
		t.Fatalf("revealed: %+v", shown.Rows[0])
	}

	o := page(t, file, apitypes.ExploreRowsRequest{Table: "orders", Limit: 5, Offset: 10})
	if len(o.Rows) != 2 || o.More || text(o.Rows[0][0]) != "11" {
		t.Fatalf("the last page: %+v", o.Rows)
	}
	if note, receipt := o.Rows[0][3], o.Rows[0][4]; !note.Truncated || *note.SizeBytes != 3300 || len(text(note)) != explore.CellBytes || receipt.Value != nil || *receipt.SizeBytes != 2 {
		t.Fatalf("note %+v receipt %+v", note, receipt)
	}
	if first := page(t, file, apitypes.ExploreRowsRequest{Table: "orders", Limit: 5}); !first.More {
		t.Fatal("a page that is not the last says so")
	}
}

func TestFiltersAreParametersAndAnUnknownTableOrColumnIsRefused(t *testing.T) {
	file := shopFile(t)
	got := page(t, file, apitypes.ExploreRowsRequest{Table: "customers", Filter: &apitypes.ExploreFilter{Column: "email", Op: apitypes.FilterContains, Value: "50%_OFF"}})
	if len(got.Rows) != 1 || text(got.Rows[0][1]) != "50%_off@x.fr" {
		t.Fatalf("contains matches the value as written, ignoring case: %+v", got.Rows)
	}
	if got := page(t, file, apitypes.ExploreRowsRequest{Table: "customers", Filter: &apitypes.ExploreFilter{Column: "email", Op: apitypes.FilterEquals, Value: "a@x.fr' OR '1'='1"}}); len(got.Rows) != 0 {
		t.Fatalf("a value is only ever a value: %+v", got.Rows)
	}
	if got := page(t, file, apitypes.ExploreRowsRequest{Table: "orders", Filter: &apitypes.ExploreFilter{Column: "customer_id", Op: apitypes.FilterEquals, Value: "2"}}); len(got.Rows) != 6 {
		t.Fatalf("equals on a number: %d rows", len(got.Rows))
	}

	q := apitypes.ExploreRowsRequest{Table: "nope"}
	_ = explore.Normalize(&q)
	if _, err := Rows(context.Background(), file, q); !errors.Is(err, explore.ErrUnknownTable) {
		t.Fatalf("unknown table: %v", err)
	}
	q = apitypes.ExploreRowsRequest{Table: "customers", Filter: &apitypes.ExploreFilter{Column: "password_hash", Op: apitypes.FilterEquals, Value: "h1"}}
	_ = explore.Normalize(&q)
	var req *explore.RequestError
	if _, err := Rows(context.Background(), file, q); !errors.As(err, &req) {
		t.Fatalf("a filter on a hidden column: %v", err)
	}
}

func TestTheExplorerNeverWritesTheFile(t *testing.T) {
	file := shopFile(t)
	before, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Overview(context.Background(), file); err != nil {
		t.Fatal(err)
	}
	page(t, file, apitypes.ExploreRowsRequest{Table: "orders", Reveal: true})
	after, _ := os.ReadFile(file)
	if string(before) != string(after) {
		t.Fatal("the file changed")
	}
	if _, err := os.Stat(file + "-wal"); err == nil {
		t.Fatal("a reader left a write-ahead log")
	}
}
