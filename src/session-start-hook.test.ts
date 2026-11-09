import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const script = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../plugins/claude-code/hooks/session-start.sh",
);
const hasBash = spawnSync("bash", ["-c", "exit 0"]).status === 0;

let bin: string | null = null;
afterEach(() => {
  if (bin) rmSync(bin, { recursive: true, force: true });
  bin = null;
});

/** Runs the hook with a fake `serenedge` on PATH that prints `status`. */
function runWithStatus(status: Record<string, unknown>) {
  bin = mkdtempSync(join(tmpdir(), "serenedge-hook-"));
  writeFileSync(join(bin, "serenedge"), `#!/usr/bin/env bash\necho '${JSON.stringify(status)}'\n`, {
    mode: 0o755,
  });
  return spawnSync("bash", [script], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` },
  });
}

const READY = {
  installed: true,
  signedIn: true,
  url: "http://x",
  project: "acme",
  state: "ready",
};

describe.skipIf(!hasBash)("session-start.sh (skipped: no bash on this platform)", () => {
  it("warns when the recorded server minimum is above this CLI (A-298)", () => {
    const r = runWithStatus({
      ...READY,
      cliVersion: "1.3.0",
      minCliVersion: "1.4.0",
      upToDate: false,
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(
      "SerenEdge: Your serenedge CLI 1.3.0 is older than 1.4.0. Run serenedge self-update and restart the agent session.",
    );
    expect(r.stdout).toContain("current project `acme`");
  });

  it("says nothing about versions when the CLI is current or nothing is recorded", () => {
    for (const upToDate of [true, null]) {
      const r = runWithStatus({ ...READY, cliVersion: "1.3.0", minCliVersion: null, upToDate });
      expect(r.status).toBe(0);
      expect(r.stdout).not.toContain("self-update");
      expect(r.stdout).toContain("current project `acme`");
    }
  });
});
