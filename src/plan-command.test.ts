import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A-335: /serenedge:plan drafts one iteration at a time and a person
// approves it. The plan schema it teaches must match packages/shared/src/plan.ts
// and human-steps.ts, or every draft comes back refused.

const plan = readFileSync(
  new URL("../plugins/claude-code/commands/plan.md", import.meta.url),
  "utf8",
).replace(/\s+/g, " ");

describe("plan command", () => {
  it("teaches the human step shape the server validates", () => {
    for (const s of [
      "{ title, guide, fields, hours }",
      "{ what, whereUrl, steps, watchOut }",
      "{ key, label, kind, envVarName?, environment?, pattern?, help? }",
      "`secret`, `text`, `url` or `file`",
      "`envVarName` and `environment`",
      "read_secret",
    ]) {
      expect(plan).toContain(s);
    }
  });

  it("names the draft payloads by kind", () => {
    for (const s of [
      "{ goal, milestones, brief? }",
      "{ iteration: { goal, problems, approach, milestone? }, plan, brief? }",
      "{ tasks: [{ key, set: { ... } }] }",
      "{ keys, reason }",
      "{ sourceKey, problems, plan }",
      "`{ body }`",
    ]) {
      expect(plan).toContain(s);
    }
  });

  it("keeps the task rules: paths, links, security notes, CI foundation", () => {
    for (const s of [
      "`paths`",
      "`dependsOnKeys`",
      "`blocksKeys`",
      "`links`",
      "`securityNotes`",
      "`securityFlags`",
      "`testedBy`",
      "`ciFoundation: true`",
      "`ciChange: true`",
      "`features.points`",
      "## What was set up",
    ]) {
      expect(plan).toContain(s);
    }
  });

  it("never stores a plan any way but a draft a person approves", () => {
    expect(plan).toContain("submit_plan_draft");
    expect(plan).toContain("approve_plan_draft");
    expect(plan).not.toMatch(/apply:\s*true/);
    expect(plan).not.toContain("readinessScore");
    expect(plan).not.toContain("—");
  });
});
