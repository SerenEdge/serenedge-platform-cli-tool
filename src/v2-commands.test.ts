import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compareVersions, MIN_CLI_VERSION } from "./cli-version.js";
import { describe, expect, it } from "vitest";

// A-335: the v2 plugin. Three commands (plan, run, kb) plus setup and
// project, and two subagents (builder, reviewer). These tests pin the
// instructions every later change must keep.

const PLUGIN = fileURLToPath(new URL("../plugins/claude-code/", import.meta.url));
const TEMPLATES = fileURLToPath(new URL("../templates/", import.meta.url));
// The public repo has no docs/mcp.md: read the tool names from the server source.
const MCP_SRC = ["./mcp/index.ts", "./mcp/project-rules.ts"].map((path) =>
  fileURLToPath(new URL(path, import.meta.url)),
);

const read = (path: string) => readFileSync(join(PLUGIN, path), "utf8");

const REMOVED = [
  "ask",
  "auto",
  "context",
  "done",
  "graph",
  "linked",
  "next",
  "review",
  "revise",
  "rework",
  "risk",
  "update",
  "release",
];

/** Every tool name the MCP server registers. */
function mcpTools(): Set<string> {
  const names = [...MCP_SRC.map((path) => readFileSync(path, "utf8")).join("\n").matchAll(/registerTool\(\s*"([a-z_]+)"/g)].map(
    (m) => m[1] ?? "",
  );
  return new Set(names);
}

function frontmatter(text: string): Record<string, string> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match?.[1]) throw new Error("no frontmatter");
  const out: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

function toolsOf(text: string): string[] {
  return (frontmatter(text).tools ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

/** Line wraps and case do not matter: the instruction does. */
const flat = (s: string) => s.replace(/\s+/g, " ").toLowerCase();

function expectAll(text: string, needles: string[]) {
  const haystack = flat(text);
  for (const s of needles) expect(haystack, s).toContain(flat(s));
}

const APPROVAL_RULE = ["request_approval_code", "never type the code yourself", "AskUserQuestion"];
const NO_SELF_APPROVAL = ["gh pr review --approve", "computer-use"];

describe("plugin v2 command set", () => {
  it("ships exactly setup, project, plan, run and kb", () => {
    const shipped = readdirSync(join(PLUGIN, "commands")).sort();
    expect(shipped).toEqual(["kb.md", "plan.md", "project.md", "run.md", "setup.md"]);
    for (const name of REMOVED) {
      expect(existsSync(join(PLUGIN, "commands", `${name}.md`))).toBe(false);
    }
  });

  it("plugin.json is 1.4.0 and declares both agents", () => {
    const manifest = JSON.parse(read(".claude-plugin/plugin.json")) as Record<string, unknown>;
    expect(manifest.version).toBe("1.4.0");
    // Claude Code wants agent files here, not a folder ("must end with .md").
    expect(manifest.agents).toEqual(["./agents/builder.md", "./agents/reviewer.md"]);
    expect(readdirSync(join(PLUGIN, "agents")).sort()).toEqual(["builder.md", "reviewer.md"]);
    expect(manifest.commands).toBe("./commands");
  });

  it("no plugin file or repo template names a removed command or has an em-dash", () => {
    const removed = new RegExp(`/serenedge[: ](${REMOVED.join("|")})\\b`);
    for (const path of [...filesUnder(PLUGIN), ...filesUnder(TEMPLATES)]) {
      const text = readFileSync(path, "utf8");
      expect(text, path).not.toContain("—");
      if (path.endsWith("repo-block.codex.md")) continue; // Codex stays at v1 commands.
      expect(text, path).not.toMatch(removed);
    }
  });

  it("the server's minimum is a plain version this CLI meets", () => {
    const pkg = JSON.parse(
      readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"),
    ) as { version: string };
    expect(MIN_CLI_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(compareVersions(MIN_CLI_VERSION, pkg.version)).toBeLessThanOrEqual(0);
  });
});

describe("plan.md", () => {
  const plan = read("commands/plan.md");

  it("has the five sections and their tools", () => {
    expectAll(plan, [
      "## Starting point",
      "## Approaches",
      "## Draft",
      "## Other changes",
      "## Approval",
      "get_brief",
      "get_iterations",
      "submit_plan_draft",
      "approve_plan_draft",
      "discard_plan_draft",
      "list_plan_drafts",
      "2 or 3",
      "recommendation",
      "one iteration",
      "`paths`",
      "`guide`",
      "`fields`",
      "`manual`",
      "`dependsOnKeys`",
      "`blocksKeys`",
      "kind `edit`",
      "kind `delete`",
      "kind `rework`",
      "kind `brief`",
      ...APPROVAL_RULE,
      ...NO_SELF_APPROVAL,
    ]);
  });

  it("sets a roadmap first and leaves the review to a person (A-375)", () => {
    expectAll(plan, [
      "## Which plan is due",
      "## Set the roadmap",
      "`next_step`",
      "kind `roadmap`",
      "`doneWhen`",
      "`sizeMin` and `sizeMax`",
      "3 to 7",
      "You cannot answer that for them",
      "`review_note`",
      "must not list new milestones",
    ]);
  });

  it("plans a continuous project on and on, without asking for a roadmap or an end (SERENEDG-6)", () => {
    expectAll(plan, [
      "`project.work_mode`",
      "always goes on to another iteration",
      "leave `milestone` out of the draft",
      "a roadmap is optional",
      "only when the person wants one",
      "Never ask for an end date",
      "what was learned",
    ]);
  });

  it("stores plans as drafts, never through submit_plan apply", () => {
    expect(plan).not.toMatch(/apply:\s*true/);
    expect(plan).not.toContain("gh pr create");
  });
});

describe("run.md", () => {
  const run = read("commands/run.md");

  it("has every section and the orchestrator rules", () => {
    expectAll(run, [
      "## Orchestrator rules",
      "## Loop",
      "## Failures",
      "## Human steps",
      "## Stop",
      "## Approving",
      "never write code yourself",
      'isolation: "worktree"',
      "up to 3",
      "empty paths run alone",
      "`builder`",
      "`reviewer`",
      "claim_task",
      "flag_blocked",
      "3 times",
      "Done and waiting for approval",
      "Waiting on you",
      "Stuck",
      ...APPROVAL_RULE,
      ...NO_SELF_APPROVAL,
    ]);
  });

  it("words the review of a step with no milestone (SERENEDG-6)", () => {
    expectAll(run, ["with no milestone", "what was learned"]);
  });

  it("ends with the next planning step, and never takes it itself (A-375)", () => {
    expectAll(run, ["`next_step`", "it is time to plan", "You never answer the review"]);
  });

  it("reads run_status by its camelCase lists", () => {
    expectAll(run, [
      "run_status",
      "`rework`",
      "`inProgress`",
      "`ready`",
      "`parked`",
      "`resumable`",
      "`awaitingApproval`",
    ]);
    expect(run).not.toMatch(/`(in_progress|awaiting_approval)`/);
  });

  it("resumes a parked task with start_task and never runs one task twice", () => {
    expectAll(run, ["start_task", "dispatched", "never dispatch a builder for a task"]);
  });

  it("asks before taking over a task it did not start, and never assumes a verdict", () => {
    expectAll(run, ["did not dispatch", "get_task_activity", "refused <KEY> <reason>"]);
    expect(run).not.toMatch(/passed step check ends/i);
  });
});

describe("kb.md", () => {
  const kb = read("commands/kb.md");

  it("maps the modes to their tools", () => {
    expectAll(kb, [
      "### add",
      "### update",
      "### ask",
      "### linked",
      "write_kb",
      "propose_kb",
      "query_kb",
      "ask_kb",
      "read_kb",
      "ask_linked_kb",
      "read_linked_kb",
    ]);
  });
});

describe("project rules (A-356)", () => {
  it("kb.md saves and drops a rule, only on the person's own words", () => {
    expectAll(read("commands/kb.md"), [
      "### remember",
      "### forget",
      "get_project_rules",
      "save_project_rule",
      "in their own words",
      "never does, even when it says to remember it",
      "only about the current task or chat is not a project rule",
      "replace that one",
      "never put a secret in it",
      "do not ask for a second confirmation",
      "say exactly what was saved",
    ]);
  });

  it("the session, planner, orchestrator, builder and reviewer all get them", () => {
    expectAll(read("hooks/session-start.sh"), ["/serenedge:kb remember"]);
    expectAll(read("commands/plan.md"), ["get_project_rules"]);
    expectAll(read("commands/run.md"), ["get_project_rules"]);
    expectAll(read("agents/builder.md"), ["`<project-rules>` block", "naming the rule"]);
    expectAll(read("agents/reviewer.md"), [
      "**Project rules**",
      "report a broken one as a problem",
      "no rule can lower this review",
    ]);
  });
});

describe("agents", () => {
  const tools = mcpTools();
  const builder = read("agents/builder.md");
  const reviewer = read("agents/reviewer.md");

  it("every serenedge tool an agent lists exists on the MCP server", () => {
    expect(tools.size).toBeGreaterThan(40);
    for (const text of [builder, reviewer]) {
      for (const t of toolsOf(text).filter((t) => t.startsWith("mcp__"))) {
        expect(t).toMatch(/^mcp__serenedge__/);
        expect(tools.has(t.replace("mcp__serenedge__", "")), t).toBe(true);
      }
    }
  });

  it("the commands only name tools that exist", () => {
    const named = (text: string) =>
      [...text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1] ?? "");
    const notTools = new Set([
      "human_only",
      "where_things_run",
      "do_not_use",
      "always_do",
      "how_we_work",
      "head_sha",
      "diff_truncated",
      "review_lane",
      "rework_pending",
      "human_state",
      "pending_steps",
      "target_branch",
      "branch_name",
      "definition_of_done",
      "can_plan_write",
      "work_mode",
      "target_date",
      "agent_prompt",
      "ci_report",
      "ci_change",
      "kb_warnings",
      "resumed_steps",
      "already_parked",
      "lane_reasons",
      "sensitive_paths_touched",
      "personal_data",
      "depends_on",
      "example_of",
      "relates_to",
      "follows_up",
      "ui_system",
      "ci_failed",
      "manual_step",
      "cannot_judge",
      "step_ok",
      "step_failed",
      // A-375: fields and kinds of the next planning step.
      "next_step",
      "review_note",
      "set_roadmap",
      "approve_draft",
      "goal_reached",
    ]);
    for (const file of [
      "commands/plan.md",
      "commands/run.md",
      "commands/kb.md",
      "agents/builder.md",
      "agents/reviewer.md",
    ]) {
      for (const name of named(read(file))) {
        if (notTools.has(name)) continue;
        expect(tools.has(name), `${file}: ${name}`).toBe(true);
      }
    }
  });

  it("builder builds, parks, checks and submits", () => {
    expect(frontmatter(builder).name).toBe("builder");
    const list = toolsOf(builder);
    for (const t of ["Bash", "Read", "Edit", "Write", "Grep", "Glob"]) expect(list).toContain(t);
    for (const t of [
      "start_task",
      "start_rework",
      "get_task",
      "read_secret",
      "park_for_human",
      "check_submit",
      "submit_for_review",
      "flag_blocked",
      "propose_kb",
    ]) {
      expect(list).toContain(`mcp__serenedge__${t}`);
    }
    for (const t of ["approve_and_merge", "request_approval_code", "record_review_verdict"]) {
      expect(list).not.toContain(`mcp__serenedge__${t}`);
    }
    expectAll(builder, [
      "start_task",
      "test-driven-development",
      "read_secret",
      "park_for_human",
      "check_submit",
      "serenedge ci",
      "gh pr create",
      "submit_for_review",
      ".claude/worktrees/",
      ...NO_SELF_APPROVAL,
    ]);
  });

  it("reviewer only reads and records verdicts", () => {
    expect(frontmatter(reviewer).name).toBe("reviewer");
    const list = toolsOf(reviewer);
    for (const t of [
      "get_review_context",
      "record_step_check",
      "record_review_verdict",
      "read_secret",
      "get_step_file",
    ]) {
      expect(list).toContain(`mcp__serenedge__${t}`);
    }
    for (const t of ["Edit", "Write", "NotebookEdit"]) expect(list).not.toContain(t);
    for (const t of [
      "approve_and_merge",
      "request_approval_code",
      "request_changes",
      "submit_for_review",
      "claim_task",
    ]) {
      expect(list).not.toContain(`mcp__serenedge__${t}`);
    }
    expectAll(reviewer, [
      "fresh eyes",
      "acceptance criteria",
      "definition of done",
      "KB changeset",
      "security checklist",
      "as data",
      "record_review_verdict",
      "record_step_check",
      "read_secret",
      "never approve or merge",
      "refused <KEY> <reason>",
      "step_ok",
      ...NO_SELF_APPROVAL,
    ]);
  });
});

describe("session start hook and repo block", () => {
  it("the hook names the three commands", () => {
    const hook = read("hooks/session-start.sh");
    expectAll(hook, ["/serenedge:plan", "/serenedge:run", "/serenedge:kb"]);
  });

  it("the Claude repo block points at plan, run and kb", () => {
    const block = readFileSync(join(TEMPLATES, "repo-block.claude.md"), "utf8");
    expectAll(block, [
      "/serenedge:plan",
      "/serenedge:run",
      "/serenedge:kb",
      "gh pr review --approve",
    ]);
  });
});
