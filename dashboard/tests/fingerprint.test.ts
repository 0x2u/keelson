import { describe, expect, it } from "vitest";
import { expectedFingerprint } from "@/lib/fingerprint";

// The vectors were computed by secrets.ExpectedFingerprint (agent/internal/secrets/connections.go), run with `go test` on
// these exact inputs. If the Go function changes its canonical form, regenerate them there, never here.
describe("expectedFingerprint", () => {
  it("equals the Go function on a typical connection", () => {
    expect(expectedFingerprint("deploy-secret-1", "telegram/ops", { token: "123456:ABC-def" })).toBe("22e365a052d25036a5e7c37bed05b85c242633e07afdd0848b50b89a937d5059");
  });

  it("equals the Go function on fields in another order and values with non-ASCII text and a newline", () => {
    expect(expectedFingerprint("s3cr3t", "variables/q", { B: "2", A: "été 🚀 \n x" })).toBe("7597f2e479ab72fad3e4ec6ca087d06a7349619a12d47c38f4d388545e1b5571");
  });

  it("equals the Go function on a connection with no secret", () => {
    expect(expectedFingerprint("s3cr3t", "webhook/hook", {})).toBe("5d14b34c395d1383310012a0ef5cc9df0dceba6a4dd3b4e35a5273120806a594");
  });

  it("does not depend on the order the fields were written in", () => {
    expect(expectedFingerprint("k", "variables/a", { A: "1", B: "2" })).toBe(expectedFingerprint("k", "variables/a", { B: "2", A: "1" }));
  });

  it("tells a rotated value, another connection and another server apart", () => {
    const base = expectedFingerprint("k", "telegram/ops", { token: "a" });
    expect(expectedFingerprint("k", "telegram/ops", { token: "b" })).not.toBe(base);
    expect(expectedFingerprint("k", "telegram/other", { token: "a" })).not.toBe(base);
    expect(expectedFingerprint("other", "telegram/ops", { token: "a" })).not.toBe(base);
  });

  it("frames the parts, so that moving a character between a field and its value changes the result", () => {
    expect(expectedFingerprint("k", "variables/a", { AB: "C" })).not.toBe(expectedFingerprint("k", "variables/a", { A: "BC" }));
  });
});
