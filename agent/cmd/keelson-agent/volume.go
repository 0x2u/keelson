package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"

	"github.com/0x2u/keelson/agent/internal/sqlitesnap"
	"github.com/0x2u/keelson/agent/internal/volumesnap"
)

// The hidden commands the backups and restores of a `volume` database run in a throwaway container (the agent binary is
// mounted in it, with the volume), and the restore of a sqlite database. They print one line of JSON, a
// volumesnap.Summary or a sqlitesnap.Summary, and exit 1 on any failure with the reason on stderr.

// volumeSnapshotCmd is `keelson-agent volume-snapshot [--owner UID:GID] DIR DST SCRATCH`: the archive of the files of DIR,
// its SQLite databases copied consistently through SCRATCH.
func volumeSnapshotCmd(ctx context.Context, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("volume-snapshot", flag.ContinueOnError)
	owner := fs.String("owner", "", "uid:gid to give the archive")
	if err := fs.Parse(args); err != nil {
		return usageError(err)
	}
	if fs.NArg() != 3 {
		return &exitError{exitUsage, errors.New("usage: keelson-agent volume-snapshot [--owner UID:GID] DIR DST SCRATCH")}
	}
	sum, err := volumesnap.Create(ctx, fs.Arg(0), fs.Arg(1), fs.Arg(2), *owner)
	return printLine(stdout, sum, err)
}

// volumeMeasureCmd is `keelson-agent volume-measure DIR`: what an archive of DIR would hold.
func volumeMeasureCmd(ctx context.Context, args []string, stdout io.Writer) error {
	if len(args) != 1 {
		return &exitError{exitUsage, errors.New("usage: keelson-agent volume-measure DIR")}
	}
	sum, err := volumesnap.Measure(ctx, args[0])
	return printLine(stdout, sum, err)
}

// volumeRestoreCmd is `keelson-agent volume-restore ARCHIVE DIR`, which replaces the files of DIR with those of the
// archive, or `keelson-agent volume-restore --recover DIR`, which settles a restore that was interrupted.
func volumeRestoreCmd(ctx context.Context, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("volume-restore", flag.ContinueOnError)
	recoverOnly := fs.Bool("recover", false, "settle an interrupted restore")
	if err := fs.Parse(args); err != nil {
		return usageError(err)
	}
	if *recoverOnly && fs.NArg() == 1 {
		if err := volumesnap.Recover(fs.Arg(0)); err != nil {
			return &exitError{exitRefused, err}
		}
		return nil
	}
	if *recoverOnly || fs.NArg() != 2 {
		return &exitError{exitUsage, errors.New("usage: keelson-agent volume-restore ARCHIVE DIR | --recover DIR")}
	}
	sum, err := volumesnap.Restore(ctx, fs.Arg(0), fs.Arg(1))
	return printLine(stdout, sum, err)
}

// sqliteRestoreCmd is `keelson-agent sqlite-restore SRC FILE`, which puts the database SRC in the place of FILE, or
// `keelson-agent sqlite-restore --recover FILE`, which settles a restore that was interrupted.
func sqliteRestoreCmd(ctx context.Context, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("sqlite-restore", flag.ContinueOnError)
	recoverOnly := fs.Bool("recover", false, "settle an interrupted restore")
	if err := fs.Parse(args); err != nil {
		return usageError(err)
	}
	if *recoverOnly && fs.NArg() == 1 {
		if err := sqlitesnap.RecoverReplace(fs.Arg(0)); err != nil {
			return &exitError{exitRefused, err}
		}
		return nil
	}
	if *recoverOnly || fs.NArg() != 2 {
		return &exitError{exitUsage, errors.New("usage: keelson-agent sqlite-restore SRC FILE | --recover FILE")}
	}
	sum, err := sqlitesnap.Replace(ctx, fs.Arg(0), fs.Arg(1))
	return printSummary(stdout, sum, err)
}

func printLine(stdout io.Writer, sum volumesnap.Summary, err error) error {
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
