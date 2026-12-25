package pastlogs

import "testing"

func TestLevelOf(t *testing.T) {
	for line, want := range map[string]Level{
		`{"time":"2026-12-20T10:00:00Z","level":"ERROR","msg":"payment refused"}`: LevelError,
		`{"level":50,"time":1766224800000,"msg":"boom"}`:                          LevelError,
		`{"level":30,"msg":"an error page was served"}`:                           LevelInfo,
		`{"severity":"WARNING","message":"slow"}`:                                 LevelWarn,
		`time=2026-12-20T10:00:00Z level=warn msg="retrying"`:                     LevelWarn,
		`ts=1 lvl=debug err="connection ERROR"`:                                   LevelDebug,
		`2026/12/20 10:00:00 [error] 31#31: *1 open() failed`:                     LevelError,
		`2026-12-20 10:00:00.000 UTC [1] FATAL:  role "app" does not exist`:       LevelError,
		`2026-12-20 10:00:00.000 UTC [1] LOG:  database system is ready`:          LevelInfo,
		"\x1b[31mERROR\x1b[0m something broke":                                    LevelError,
		`npm ERR! missing script: start`:                                          LevelError,
		`panic: runtime error: index out of range`:                                LevelError,
		`Traceback (most recent call last):`:                                      LevelError,
		`WARNING: This is a development server.`:                                  LevelWarn,
		`INFO:     Uvicorn running on http://0.0.0.0:8000`:                        LevelInfo,
		"10:00AM \x1b[31mERR\x1b[0m request failed error=timeout":                 LevelError,
		`[Warning] Aborted connection 12`:                                         LevelWarn,
		`{"msg":"a [error] page", "level":"info"}`:                                LevelInfo,
		// What a line is about is not how serious it is.
		`GET /errors/404 200 12ms`:             LevelNone,
		`no error was found`:                   LevelNone,
		`loaded INFORMATION_SCHEMA`:            LevelNone,
		`user level: admin`:                    LevelNone,
		``:                                     LevelNone,
		`10.0.0.1 - - "GET /?level=error" 200`: LevelNone,
	} {
		if got := LevelOf(line); got != want {
			t.Errorf("%q: %q, want %q", line, got, want)
		}
	}
}
