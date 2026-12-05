package steps

import (
	"errors"
	"strings"
	"testing"
)

func TestScrubberHidesEveryLineOfASecretButNotShortValues(t *testing.T) {
	s := newScrubber(map[string]string{
		"KEY":   "-----BEGIN KEY-----\nabcdef123456\n-----END KEY-----",
		"TOKEN": "tok_123456789",
		"SHORT": "on",
	})
	for in, want := range map[string]string{
		"using tok_123456789 now":  "using [redacted] now",
		"abcdef123456":             "[redacted]",
		"-----BEGIN KEY-----":      "[redacted]",
		"the flag is on, it is on": "the flag is on, it is on",
		"nothing here":             "nothing here",
	} {
		if got := s.clean(in); got != want {
			t.Errorf("clean(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestScrubberReplacesTheLongestValueWhole(t *testing.T) {
	s := newScrubber(map[string]string{"A": "secret-value", "B": "secret-value-and-more"})
	if got := s.clean("x secret-value-and-more y"); got != "x [redacted] y" {
		t.Errorf("%q", got)
	}
}

func TestScrubberKeepsTheValuesOfPublicNames(t *testing.T) {
	s := newScrubber(map[string]string{
		"NODE_ENV":            "production",
		"NEXT_PUBLIC_SITE":    "https://shop.example.com",
		"DATABASE_URL":        "postgres://shop:hunter22@db/shop_production",
		"SENTRY_PROJECT_SLUG": "production-shop",
	})
	in := "Environment check (NODE_ENV=production) for https://shop.example.com, db postgres://shop:hunter22@db/shop_production, sentry production-shop"
	want := "Environment check (NODE_ENV=production) for https://shop.example.com, db [redacted], sentry [redacted]"
	if got := s.clean(in); got != want {
		t.Errorf("clean = %q\nwant  %q", got, want)
	}
}

func TestScrubbedErrorsKeepTheirChain(t *testing.T) {
	cause := errors.New("denied: tok_123456789")
	wrapped := newScrubber(map[string]string{"T": "tok_123456789"}).err(cause)
	if wrapped.Error() != "denied: [redacted]" || !errors.Is(wrapped, cause) {
		t.Errorf("%v", wrapped)
	}
	if got := newScrubber(nil).err(cause); got != cause {
		t.Error("an error with nothing to hide is returned as it is")
	}
	if newScrubber(nil).err(nil) != nil {
		t.Error("no error stays no error")
	}
}

func TestOutputNotesAreNeverLeftOutButLinesAre(t *testing.T) {
	var b strings.Builder
	o := &output{w: &b, scrub: newScrubber(nil)}
	for range maxStepLines + 5 {
		o.line("x")
	}
	o.note("a note")
	o.finish()
	o.finish()
	got := b.String()
	if strings.Count(got, "x\n") != maxStepLines || !strings.Contains(got, "a note\n") || strings.Count(got, "5 more line(s)") != 1 {
		t.Errorf("%d lines, output tail %q", strings.Count(got, "x\n"), got[len(got)-80:])
	}
}
