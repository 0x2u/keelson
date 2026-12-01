package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"text/tabwriter"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
)

// capabilitiesCmd prints everything the schema can express and what this agent does about it: implemented (I), or
// reserved (R): the name is kept free, the loader refuses it and the dashboard shows it as planned. It is the table the
// loader, the API and the dashboard's menus read, so it is also the answer to "can I write this in a file".
func capabilitiesCmd(args []string, out io.Writer) error {
	fs := flag.NewFlagSet("capabilities", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	format := fs.String("format", "text", "text or json (the body of GET /v2/capabilities)")
	if err := fs.Parse(args); err != nil {
		return &exitError{exitUsage, err}
	}
	if fs.NArg() != 0 || (*format != "text" && *format != "json") {
		return &exitError{exitUsage, errors.New("usage: keelson-agent capabilities [--format text|json]")}
	}
	caps, types := model.Capabilities(), model.ConnectionTypes()
	if *format == "json" {
		b, err := json.MarshalIndent(apitypes.Capabilities{Capabilities: caps, ConnectionTypes: types, Events: model.KnownEvents()}, "", "  ")
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(out, "%s\n", b)
		return err
	}
	tw := tabwriter.NewWriter(out, 0, 4, 2, ' ', 0)
	fmt.Fprintln(tw, "FAMILY\tNAME\tSTATE\tSUMMARY")
	for _, c := range caps {
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", c.Family, c.Name, c.State, c.Summary)
	}
	fmt.Fprintln(tw, "\t\t\t")
	fmt.Fprintln(tw, "CONNECTION TYPE\tSCOPE\tSLOTS\tSUMMARY")
	for _, t := range types {
		slots := ""
		for i, s := range t.Slots {
			if i > 0 {
				slots += ","
			}
			slots += s
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", t.Name, t.Scope, slots, t.Summary)
	}
	return tw.Flush()
}
