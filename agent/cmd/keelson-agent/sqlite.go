package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"

	"github.com/0x2u/keelson/agent/internal/sqlitesnap"
)

// The hidden commands the backups of a sqlite database run in a throwaway container (the agent binary is mounted in it):
// they print one line of JSON, sqlitesnap.Summary, and exit 1 on any failure with the reason on stderr.

// sqliteSnapshotCmd is `keelson-agent sqlite-snapshot [--owner UID:GID] SRC DST`: a consistent copy of a database that may be in
// use, checked with PRAGMA integrity_check.
func sqliteSnapshotCmd(ctx context.Context, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("sqlite-snapshot", flag.ContinueOnError)
	owner := fs.String("owner", "", "uid:gid to give the copy")
	if err := fs.Parse(args); err != nil {
		return usageError(err)
	}
	if fs.NArg() != 2 {
		return &exitError{exitUsage, errors.New("usage: keelson-agent sqlite-snapshot [--owner UID:GID] SRC DST")}
	}
	sum, err := sqlitesnap.Snapshot(ctx, fs.Arg(0), fs.Arg(1), *owner)
	return printSummary(stdout, sum, err)
}

// sqliteCheckCmd is `keelson-agent sqlite-check [--rows] [--no-integrity] FILE`: a description of a database, its integrity
// checked unless told not to.
func sqliteCheckCmd(ctx context.Context, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("sqlite-check", flag.ContinueOnError)
	rows := fs.Bool("rows", false, "count the rows of each table")
	noIntegrity := fs.Bool("no-integrity", false, "skip PRAGMA integrity_check")
	if err := fs.Parse(args); err != nil {
		return usageError(err)
	}
	if fs.NArg() != 1 {
		return &exitError{exitUsage, errors.New("usage: keelson-agent sqlite-check [--rows] [--no-integrity] FILE")}
	}
	sum, err := sqlitesnap.Check(ctx, fs.Arg(0), sqlitesnap.Options{Integrity: !*noIntegrity, Rows: *rows})
	return printSummary(stdout, sum, err)
}

func printSummary(stdout io.Writer, sum sqlitesnap.Summary, err error) error {
	if err != nil {
		return &exitError{exitRefused, err}
	}
	b, err := json.Marshal(sum)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(stdout, "%s\n", b)
	return err
}

func usageError(err error) error {
	if errors.Is(err, flag.ErrHelp) {
		return err
	}
	return &exitError{exitUsage, nil}
}
