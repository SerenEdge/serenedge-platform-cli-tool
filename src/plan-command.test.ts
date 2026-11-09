import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) =>
  readFileSync(new URL(`../plugins/claude-code/commands/${name}`, import.meta.url), "utf8");

describe("plan and revise commands", () => {
  const plan = read("plan.md");
  const revise = read("revise.md");

  it("plan.md carries the task analysis and the strict schema", () => {
    for (const s of [
      "## Task analysis",
      "Stage 3.5",
      "securityNotes",
      "reviewCheck",
      "testedBy",
      "Security and manual work",
      "plan/<YYYY-MM-DD>-<topic>",
      "gh pr create --base dev",
    ]) {
      expect(plan).toContain(s);
    }
    expect(plan).not.toContain("readinessScore");
    expect(plan).not.toContain("—");
  });

  it("revise.md follows the same analysis and branch rules", () => {
    for (const s of [
      "## Task analysis",
      "plan/<YYYY-MM-DD>-",
      "gh pr create --base dev",
      "summary",
    ]) {
      expect(revise).toContain(s);
    }
    expect(revise).not.toContain("—");
  });
});
