import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const script = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../plugins/claude-code/hooks/block-ci-report.sh",
);
const hasSh = spawnSync("sh", ["-c", "exit 0"]).status === 0;

function run(command: string) {
  const input = JSON.stringify({
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command },
  });
  return spawnSync("sh", [script], { input, encoding: "utf8" });
}

describe.skipIf(!hasSh)("block-ci-report.sh (skipped: no `sh` on this platform)", () => {
  it("denies a curl to /api/agent/tasks/X-1/ci-report", () => {
    const r = run(
      `curl -X POST -d '{"steps":[]}' https://platform.serenedge.com/api/agent/tasks/X-1/ci-report`,
    );
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.hookSpecificOutput.hookEventName).toBe("PreToolUse");
    expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(out.hookSpecificOutput.permissionDecisionReason).toBe(
      "Upload CI reports only with serenedge ci.",
    );
  });

  it("allows serenedge ci", () => {
    const r = run("serenedge ci");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("");
  });

  it("allows empty or malformed input", () => {
    const r = spawnSync("sh", [script], { input: "not json", encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("");
  });
});
