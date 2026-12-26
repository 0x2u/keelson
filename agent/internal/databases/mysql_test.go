package databases

import (
	"bytes"
	"compress/gzip"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func gzipped(t *testing.T, text string) string {
	t.Helper()
	var b bytes.Buffer
	z := gzip.NewWriter(&b)
	if _, err := io.WriteString(z, text); err != nil {
		t.Fatal(err)
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "dump")
	if err := os.WriteFile(path, b.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

const mysqlEnd = "\n-- Dump completed on 2026-12-26 20:16:00\n"

func TestAMySQLDumpLosesItsDefinersAndNothingElse(t *testing.T) {
	// The rows of a table are one line, here longer than what is read at once, and hold what looks like a clause.
	rows := "INSERT INTO `t` VALUES ('" + strings.Repeat("x", 3<<20) + "/*!50013 DEFINER=`a`@`%` */ CREATE DEFINER=`a`@`%` FUNCTION');\n"
	in := "CREATE TABLE `t` (\n  `n` int\n);\n" + rows +
		"/*!50003 CREATE*/ /*!50017 DEFINER=`shop-db`@`%`*/ /*!50003 TRIGGER `x` AFTER INSERT ON `t` FOR EACH ROW SET @a = 1 */;;\n" +
		"/*!50106 CREATE*/ /*!50117 DEFINER=`o``dd`@`%`*/ /*!50106 EVENT `e` ON SCHEDULE EVERY 1 DAY DO SET @a = 1 */ ;;\n" +
		"/*!50001 CREATE VIEW `v` AS SELECT 1*/;\n" +
		"/*!50001 CREATE ALGORITHM=UNDEFINED */\n/*!50013 DEFINER=`shop-db`@`%` SQL SECURITY DEFINER */\n/*!50001 VIEW `v` AS select 1 */;\n" +
		"CREATE DEFINER=`shop-db`@`%` FUNCTION `f`() RETURNS int\nRETURN 1 ;;\n" + mysqlEnd
	want := "CREATE TABLE `t` (\n  `n` int\n);\n" + rows +
		"/*!50003 CREATE*/ /*!50017 */ /*!50003 TRIGGER `x` AFTER INSERT ON `t` FOR EACH ROW SET @a = 1 */;;\n" +
		"/*!50106 CREATE*/ /*!50117 */ /*!50106 EVENT `e` ON SCHEDULE EVERY 1 DAY DO SET @a = 1 */ ;;\n" +
		"/*!50001 CREATE VIEW `v` AS SELECT 1*/;\n" +
		"/*!50001 CREATE ALGORITHM=UNDEFINED */\n/*!50013 SQL SECURITY DEFINER */\n/*!50001 VIEW `v` AS select 1 */;\n" +
		"CREATE FUNCTION `f`() RETURNS int\nRETURN 1 ;;\n" + mysqlEnd
	var out bytes.Buffer
	objects, err := readMySQLDump(gzipped(t, in), &out)
	if err != nil || objects != 5 {
		t.Fatalf("%d objects, %v", objects, err)
	}
	if got := out.String(); got != want {
		t.Errorf("got:\n%s\nwant:\n%s", strings.ReplaceAll(got, rows, "ROWS\n"), strings.ReplaceAll(want, rows, "ROWS\n"))
	}
}

func TestAMySQLDumpThatIsCutShortIsNotABackup(t *testing.T) {
	const table = "CREATE TABLE `t` (n int);\nINSERT INTO `t` VALUES (1);\n"
	if _, err := readMySQLDump(gzipped(t, table), io.Discard); err == nil || !strings.Contains(err.Error(), "cut short") {
		t.Errorf("without its last line: %v", err)
	}
	if _, err := readMySQLDump(gzipped(t, table+"-- Dump completed\nINSERT"), io.Discard); err == nil {
		t.Error("something follows its last line")
	}
	path := gzipped(t, table+strings.Repeat("-- x\n", 1000)+mysqlEnd)
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, b[:len(b)-12], 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := readMySQLDump(path, io.Discard); err == nil {
		t.Error("a file cut in its compressed data was read")
	}
	if _, err := readMySQLDump(gzipped(t, "-- MySQL dump\n"+mysqlEnd), io.Discard); !errors.Is(err, errNoObject) {
		t.Errorf("an empty database: %v", err)
	}
}
