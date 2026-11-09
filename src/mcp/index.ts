import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

export type ServerContext = {
  url: string;
  token: string;
  /** Project slug for the directory this server was launched in, or null. */
  project: string | null;
  /** Display name of the signed-in user, for `serenedge_status`. */
  user: string | null;
};

/** Re-read per tool call so a project switch needs no reconnect (A-081). */
export type ContextResolver = () => ServerContext | { error: string };

/** Persists a project mapping. Supplied by the CLI, which owns config.json. */
export type ProjectWriter = (slug: string) => void;

/**
 * Records the outcome of an authenticated call: `false` for a 401, `true` for
 * a success. Supplied by the CLI, which owns config.json - this package never
 * reads or writes it. The CLI stamps a rejection so `status --offline` (and so
 * the local-only session-start hook) can report a revoked token instead of
 * claiming the machine is signed in.
 */
export type AuthResultWriter = (ok: boolean) => void;

/**
 * Who is calling (A-298). The MCP server ships inside the serenedge CLI
 * bundle, so its version is the CLI's: the CLI reads it from its own
 * package.json and passes it in, one version source for both.
 * `onMinCliVersion` hands the server's minimum back to the CLI, which records
 * it in config.json so the local-only session hook can warn about an old CLI.
 */
export type ClientInfo = {
  version: string;
  onMinCliVersion?: (minCliVersion: string) => void;
};

/** Must equal CLI_VERSION_HEADER in @serenedge/shared (the CLI tests check). */
export const CLI_VERSION_HEADER = "x-serenedge-cli-version";

/** One entry of `GET /api/agent/projects` (A-080), declared once. */
export type AgentProject = {
  slug: string;
  name: string;
  status: string;
  roles: string[];
  open_tasks: number;
};

type ApiResult = { ok: true; data: unknown } | { ok: false; error: string };

/**
 * The one message for "this machine has no usable token". The CLI hands it
 * back when config.json is missing; `callApi` reuses it for a 401, so a
 * revoked or expired token reads the same way as a missing one instead of
 * surfacing the API's bare `unauthorized`.
 */
export const NOT_SIGNED_IN =
  "Not signed in to SerenEdge. Run `/serenedge setup` in Claude Code, or " +
  "`serenedge login` in a terminal.";

const NOT_MAPPED =
  "This repo is not mapped to a SerenEdge project. Call `list_my_projects` and then " +
  "`switch_project`, or run `serenedge project use <slug>` in a terminal.";

function textResult(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

function errorResult(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

async function callApi(
  ctx: ServerContext,
  path: string,
  init: { method?: string; body?: unknown } | undefined,
  onAuthResult: AuthResultWriter | undefined,
  clientInfo: ClientInfo,
): Promise<ApiResult> {
  const base = ctx.url.replace(/\/$/, "");
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      method: init?.method ?? "GET",
      headers: {
        authorization: `Bearer ${ctx.token}`,
        [CLI_VERSION_HEADER]: clientInfo.version,
        ...(init?.body ? { "content-type": "application/json" } : {}),
      },
      body: init?.body ? JSON.stringify(init.body) : undefined,
    });
  } catch (error) {
    return { ok: false, error: `Could not reach ${base}: ${(error as Error).message}` };
  }
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { error: text };
  }
  if (res.status === 401) {
    // The token exists but the server rejected it (revoked, expired, wrong
    // host). `{"error":"unauthorized"}` tells the agent nothing it can act on.
    onAuthResult?.(false);
    return { ok: false, error: NOT_SIGNED_IN };
  }
  // 426: this CLI is older than the server accepts. The error already says
  // to run serenedge self-update; the minimum is recorded for the session hook.
  const fields = (json && typeof json === "object" ? json : {}) as {
    minVersion?: unknown;
    minCliVersion?: unknown;
  };
  const min = res.status === 426 ? fields.minVersion : fields.minCliVersion;
  if (typeof min === "string") clientInfo.onMinCliVersion?.(min);
  if (!res.ok) {
    // Anything else (500, 404, a rate limit) says nothing about the token, so
    // it neither sets nor clears the recorded rejection.
    return {
      ok: false,
      error: (json as { error?: string }).error ?? `Request failed (${res.status})`,
    };
  }
  onAuthResult?.(true);
  return { ok: true, data: json };
}

/** Builds the MCP server with the SerenEdge tools bound to a context resolver. */
export function buildServer(
  resolve: ContextResolver,
  writeProject: ProjectWriter,
  onAuthResult: AuthResultWriter | undefined,
  clientInfo: ClientInfo,
): McpServer {
  const server = new McpServer({ name: "serenedge", version: clientInfo.version });

  /** Resolves context or returns the tool error to hand straight back. */
  function ctx(): ServerContext | { error: string } {
    return resolve();
  }

  /** Runs an API call after resolving; short-circuits when not signed in. */
  async function api(path: string, init?: { method?: string; body?: unknown }): Promise<ApiResult> {
    const c = ctx();
    if ("error" in c) return { ok: false, error: c.error };
    return callApi(c, path, init, onAuthResult, clientInfo);
  }

  /**
   * The projects list, fetched and shape-cast in one place: `list_my_projects`
   * and `switch_project` both need it and must agree on the shape.
   */
  async function fetchProjects(
    c: ServerContext,
  ): Promise<{ ok: true; projects: AgentProject[] } | { ok: false; error: string }> {
    const res = await callApi(c, "/api/agent/projects", undefined, onAuthResult, clientInfo);
    if (!res.ok) return res;
    const { projects = [] } = res.data as { projects?: AgentProject[] };
    return { ok: true, projects };
  }

  /** Explicit argument wins, then the current project, else an error. */
  function pickProject(explicit?: string): { slug: string } | { error: string } {
    if (explicit) return { slug: explicit };
    const c = ctx();
    if ("error" in c) return { error: c.error };
    if (!c.project) return { error: NOT_MAPPED };
    return { slug: c.project };
  }

  server.registerTool(
    "list_my_tasks",
    {
      description:
        "List tasks assigned to you, optionally filtered to one project slug. Rows carry manual_work; a task with manual_work true is run on the board by a person, so skip it.",
      inputSchema: { project: z.string().optional() },
    },
    async ({ project }) => {
      const c = ctx();
      if ("error" in c) return errorResult(c.error);
      const slug = project ?? c.project;
      const res = await api(
        `/api/agent/tasks${slug ? `?project=${encodeURIComponent(slug)}` : ""}`,
      );
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "list_ready_tasks",
    {
      description:
        "List ready tasks nobody holds yet and you may claim (highest points first), optionally for one project slug. list_my_tasks only shows tasks already assigned to you; use this to find new work, then claim_task. Rows carry manual_work and manual_hours; tasks with manual_work true are sorted last and must be claimed on the board, not with claim_task. Auto Mode passes forAutoMode: true, which leaves out tasks with manual work entirely (excludeManual defaults to forAutoMode).",
      inputSchema: {
        project: z.string().optional(),
        forAutoMode: z.boolean().optional(),
        excludeManual: z.boolean().optional(),
      },
    },
    async ({ project, forAutoMode, excludeManual }) => {
      const c = ctx();
      if ("error" in c) return errorResult(c.error);
      const slug = project ?? c.project;
      const query = new URLSearchParams();
      if (slug) query.set("project", slug);
      if (excludeManual ?? forAutoMode === true) query.set("excludeManual", "1");
      const qs = query.toString();
      const res = await api(`/api/agent/ready-tasks${qs ? `?${qs}` : ""}`);
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "get_task",
    {
      description: "Get one task by key, including its manual steps and agent prompt.",
      inputSchema: { key: z.string() },
    },
    async ({ key }) => {
      const res = await api(`/api/agent/tasks/${encodeURIComponent(key)}`);
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "claim_task",
    {
      description:
        "Claim a ready task by key. Fails if you are at the claim cap or hold an overdue task. Refused (409, with the board link) for a task with manual work (manual_work true): a person claims those on the board so the time box starts there.",
      inputSchema: { key: z.string() },
    },
    async ({ key }) => {
      const res = await api(`/api/agent/tasks/${encodeURIComponent(key)}/claim`, {
        method: "POST",
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "start_task",
    {
      description:
        "Move your claimed task to in_progress. Returns the branch name and git instructions.",
      inputSchema: { key: z.string() },
    },
    async ({ key }) => {
      const res = await api(`/api/agent/tasks/${encodeURIComponent(key)}/start`, {
        method: "POST",
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "start_rework",
    {
      description:
        "Pick up a task the reviewer sent back for changes (list_my_tasks shows rework_pending: true). Starts the rework countdown, whose hours the reviewer set, at the moment you call it, and returns the reviewer's notes, the rework deadline, the git commands and the task bundle. Calling it again does not restart the clock.",
      inputSchema: { key: z.string() },
    },
    async ({ key }) => {
      const res = await api(`/api/agent/tasks/${encodeURIComponent(key)}/rework`, {
        method: "POST",
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "submit_for_review",
    {
      description:
        'Move your task to in_review with a short summary. The KB contribution gate (A-033) runs first; pass kbWaiverReason to waive the KB proposal requirement when the work genuinely has no such change. prUrl is required: open the pull request for the task branch first and pass its URL, which the reviewer opens from the review card. dodChecks confirms the Definition of Done: one { item, evidence } per unticked "- [ ]" line, item being that line\'s text and evidence one line (at least 3 characters) saying how you checked it; the reviewer sees them, and an unconfirmed item is refused by name. dependsOnKeys lists the keys of other tasks in this project this work depends on (an unknown key is refused); the reviewer sees them. kbReconfirm lists KB entry keys whose codePaths match files your pull request changed and that you did not edit, when they are still accurate (otherwise the submit is refused naming the stale keys). The server also refuses a pull request over the project changed-lines limit (lockfiles excluded) unless the plan allowed it, and a change to sensitive paths (migrations, dependency manifests, Docker, .env, CI or the paths the project lists) moves the task to human review.',
      inputSchema: {
        key: z.string(),
        summary: z.string(),
        kbWaiverReason: z.string().optional(),
        prUrl: z.string(),
        dodChecks: z.array(z.object({ item: z.string(), evidence: z.string().min(3) })).optional(),
        dependsOnKeys: z.array(z.string()).optional(),
        kbReconfirm: z.array(z.string()).optional(),
      },
    },
    async ({ key, summary, kbWaiverReason, prUrl, dodChecks, dependsOnKeys, kbReconfirm }) => {
      const res = await api(`/api/agent/tasks/${encodeURIComponent(key)}/submit`, {
        method: "POST",
        body: {
          summary,
          prUrl,
          ...(kbWaiverReason ? { kbWaiverReason } : {}),
          ...(dodChecks && dodChecks.length > 0 ? { dodChecks } : {}),
          ...(dependsOnKeys && dependsOnKeys.length > 0 ? { dependsOnKeys } : {}),
          ...(kbReconfirm && kbReconfirm.length > 0 ? { kbReconfirm } : {}),
        },
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "flag_blocked",
    {
      description:
        "Say a task cannot go on without a person: a conflict or failing check you cannot fix, an unclear requirement, missing access, or a manual step. Give a specific reason (5 to 500 characters). The Project Head and reviewers get an in-app and browser alert. Then stop work on this task.",
      inputSchema: { key: z.string(), reason: z.string() },
    },
    async ({ key, reason }) => {
      const res = await api(`/api/agent/tasks/${encodeURIComponent(key)}/blocked`, {
        method: "POST",
        body: { reason },
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "delete_task",
    {
      description:
        "Delete a task that has not been started, for example a placeholder that was merged into another task. Requires plan.write (the Project Head, the owner or an admin). A backlog, ready, blocked or assigned task can be deleted; an in_progress, in_review or done task is refused. A task other tasks depend on is refused and the dependents are named; pass detach_dependents:true to delete it and drop those dependencies in the same step. Everything that references the task goes with it (dependencies, manual steps, thread, PR rows, reviews, KB task links, notifications), project statuses are recomputed and the delete is written to the audit log. This cannot be undone. Defaults to the current project.",
      inputSchema: {
        key: z.string(),
        project: z.string().optional(),
        detach_dependents: z.boolean().optional(),
      },
    },
    async ({ key, project, detach_dependents }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const res = await api(
        `/api/agent/projects/${encodeURIComponent(picked.slug)}/tasks/${encodeURIComponent(key)}/delete`,
        { method: "POST", body: { detach_dependents: detach_dependents ?? false } },
      );
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "get_review_queue",
    {
      description:
        "Reviewer: tasks waiting for review in this project, oldest first, with PR and platform check state. Needs task.review.",
      inputSchema: { project: z.string().optional() },
    },
    async ({ project }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const res = await api(`/api/agent/review/queue?project=${encodeURIComponent(picked.slug)}`);
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "get_review_context",
    {
      description:
        "Reviewer: everything needed to judge one task. Its bundle, the developer's summary, live PR state and check runs, the diff (truncated past 3000 lines), head_sha, the merge guard result and auto_mode, plus review_lane and lane_reasons (a human-lane task is never approved by an agent), sensitive_paths_touched (each { group, path }) and declared_dependencies (the keys given at submit). Pass head_sha to approve_and_merge.",
      inputSchema: { project: z.string().optional(), task: z.string() },
    },
    async ({ project, task }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const res = await api(
        `/api/agent/review/context?project=${encodeURIComponent(picked.slug)}&task=${encodeURIComponent(task)}`,
      );
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "approve_and_merge",
    {
      description:
        "Reviewer, Auto Mode only (needs task.review and pr.merge). Approves and merges the task's PR once every guard passes: Auto Mode on, task in review, PR open against the task's target branch, head unchanged since get_review_context (pass its head_sha), no conflicts, the platform check and every CI check passed, the local CI report passed for the head (or a quick report after a rebase), hygiene gate met. A task that waived its KB requirement is refused until you pass kbWaiverAccepted: true, which says you read the waiver reason (in the context bundle) and accept it. A task that changes CI is never merged here: use comment_review. Nothing merges if any fails; the failures come back.",
      inputSchema: {
        project: z.string().optional(),
        task: z.string(),
        headSha: z.string(),
        summary: z.string(),
        kbWaiverAccepted: z.boolean().optional(),
      },
    },
    async ({ project, task, headSha, summary, kbWaiverAccepted }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const res = await api("/api/agent/review/merge", {
        method: "POST",
        body: {
          project: picked.slug,
          task,
          headSha,
          summary,
          ...(kbWaiverAccepted !== undefined ? { kbWaiverAccepted } : {}),
        },
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "request_changes",
    {
      description:
        "Reviewer, Auto Mode only. Sends the task back to its developer. The note is what the developer's agent works from, so include the context: what is wrong and where, the failing check names with the log lines you read, or for a conflict the base branch and the instruction to rebase and resolve. Use kind rebase when the merge guard says the target branch changed in files this task touches since its CI run: list those paths and say to rebase on the target branch, run serenedge ci --quick, push and resubmit. A rebase send-back never counts against the developer: no review failure, no lost points and no late hours.",
      inputSchema: {
        project: z.string().optional(),
        task: z.string(),
        note: z.string(),
        redoHours: z.number(),
        kind: z.enum(["review", "ci", "conflict", "rebase"]),
      },
    },
    async ({ project, task, note, redoHours, kind }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const res = await api("/api/agent/review/changes", {
        method: "POST",
        body: { project: picked.slug, task, note, redoHours, kind },
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "comment_review",
    {
      description:
        "Reviewer, any mode. Records your recommendation (approve, changes or blocked) on the task thread and alerts the Project Head and reviewers. Use it when Auto Mode is off.",
      inputSchema: {
        project: z.string().optional(),
        task: z.string(),
        verdict: z.enum(["approve", "changes", "blocked"]),
        notes: z.string(),
      },
    },
    async ({ project, task, verdict, notes }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const res = await api("/api/agent/review/comment", {
        method: "POST",
        body: { project: picked.slug, task, verdict, notes },
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "ask_task_question",
    {
      description:
        "Post a question on a task's Q&A thread. Notifies the Architect. Requires full visibility of the task. Set blocking: true when the work cannot be merged until it is answered: the task then cannot merge while the question is open. To record something already decided, use record_decision, not a question.",
      inputSchema: { key: z.string(), text: z.string(), blocking: z.boolean().optional() },
    },
    async ({ key, text, blocking }) => {
      const res = await api(`/api/agent/tasks/${encodeURIComponent(key)}/thread`, {
        method: "POST",
        body: blocking === undefined ? { text } : { text, blocking },
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "record_decision",
    {
      description:
        "Record a decision on a task's thread (for example one made or relayed on the Project Head's behalf). It is stored as a decision, never as an open question, and logged on the task's activity. kbKey optionally names an existing knowledge base entry the decision refers to. Requires full visibility of the task.",
      inputSchema: {
        key: z.string(),
        decision: z.string().min(5).max(2000),
        kbKey: z.string().optional(),
      },
    },
    async ({ key, decision, kbKey }) => {
      const res = await api(`/api/agent/tasks/${encodeURIComponent(key)}/decision`, {
        method: "POST",
        body: kbKey ? { decision, kbKey } : { decision },
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "get_task_thread",
    {
      description: "Read a task's Q&A thread (questions and answers, oldest first).",
      inputSchema: { key: z.string() },
    },
    async ({ key }) => {
      const res = await api(`/api/agent/tasks/${encodeURIComponent(key)}/thread`);
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "get_task_activity",
    {
      description:
        "Read a task's activity timeline, oldest first: every gate it passed (claim, start, submit, CI, dod, merge attempts and holds, blocks, rework, dependency and link changes, messages, KB writes, points), with the actor kind (user, agent, system, github, client). The Project Head, the Owner, an admin or a reviewer gets the full view; the task's assignee gets their own view without private data fields. Anyone else is refused.",
      inputSchema: { key: z.string() },
    },
    async ({ key }) => {
      const res = await api(`/api/agent/task-activity?key=${encodeURIComponent(key)}`);
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "get_project_summary",
    {
      description:
        "Project tracking type and features (points, money), schedule status, milestone progress and task counts. Defaults to the current project.",
      inputSchema: { project: z.string().optional() },
    },
    async ({ project }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const res = await api(`/api/agent/projects/${encodeURIComponent(picked.slug)}/summary`);
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  // --- Releases, dev into main (A-241) -------------------------------------

  server.registerTool(
    "get_release_status",
    {
      description:
        "Project Head, Owner or admin. The open release PR (dev into main) with its GitHub check runs, the merge commits on dev since the last merged release oldest first (sha, parent_sha, task_key and the task's latest full local CI report), and waiting_for_fixes (the keys of open fix tasks of CI escapes recorded on this release; the release waits for them). release is null when none is open. Defaults to the current project.",
      inputSchema: { project: z.string().optional() },
    },
    async ({ project }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const res = await api(`/api/agent/projects/${encodeURIComponent(picked.slug)}/release`);
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "open_release_pr",
    {
      description:
        "Project Head, Owner or admin. Opens the release PR from dev into main through the GitHub App, titled Release <date>, listing the tasks merged since the last release. Refused when a release PR is already open or dev has nothing new. A person merges it on GitHub, with a merge commit (a squash or rebase merge keeps main...dev from advancing, so later releases would list old merges again). Defaults to the current project.",
      inputSchema: { project: z.string().optional() },
    },
    async ({ project }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const res = await api(`/api/agent/projects/${encodeURIComponent(picked.slug)}/release`, {
        method: "POST",
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "report_ci_escape",
    {
      description:
        "Project Head, Owner or admin, after the Head confirmed the finding. Records a CI escape on a done task whose local CI report said pass while its own head fails the same step: a strike against its assignee, a points penalty (the project's CI escape share of the task's credited points, on projects with points), and a linked fix task <KEY>-fix worth 0 points, in progress for the same developer with fixHours as its time box (unassigned when that developer left the project). The release waits for the fix. Defaults to the current project.",
      inputSchema: {
        project: z.string().optional(),
        task: z.string(),
        releasePrUrl: z.string(),
        failingStep: z.string(),
        evidence: z.string(),
        fixHours: z.number(),
      },
    },
    async ({ project, task, releasePrUrl, failingStep, evidence, fixHours }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const res = await api(`/api/agent/tasks/${encodeURIComponent(task)}/ci-escape`, {
        method: "POST",
        body: { project: picked.slug, releasePrUrl, failingStep, evidence, fixHours },
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  // --- Knowledge base (A-034) ---------------------------------------------

  server.registerTool(
    "get_context",
    {
      description:
        "Knowledge-base context for a task: entries linked to it plus every active project convention. Read these before writing code and follow them exactly.",
      inputSchema: { key: z.string() },
    },
    async ({ key }) => {
      const res = await api(`/api/agent/kb/context?task=${encodeURIComponent(key)}`);
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "ask_kb",
    {
      description:
        "Search a project's knowledge base for a fuzzy question and get back the most relevant entries as key, title, type and a short snippet. Bodies are not included: call read_kb with a key for the one entry you want. For an exact question, use query_kb instead. No answer is synthesized: read the entries and write the answer yourself. A separate `linked` group lists the best hits from linked projects (read them with read_linked_kb); pass includeLinked: false to skip it. Defaults to the current project.",
      inputSchema: {
        project: z.string().optional(),
        question: z.string(),
        includeLinked: z.boolean().optional(),
      },
    },
    async ({ project, question, includeLinked }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const params = new URLSearchParams({ project: picked.slug, q: question });
      if (includeLinked === false) params.set("linked", "0");
      const res = await api(`/api/agent/kb/ask?${params.toString()}`);
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "query_kb",
    {
      description:
        'Exact structured lookup over a project\'s knowledge base: filter by entry type, the task that created the entry, status, relation or update time, and get back a compact row per match with no bodies. Use this when you know what you are looking for ("every decision from PROJ-12", "every endpoint this project documents"); use ask_kb when the question is fuzzy. Call read_kb for the one entry you want to read. Defaults to the current project.',
      inputSchema: {
        project: z.string().optional(),
        type: z
          .enum([
            "decision",
            "interface",
            "convention",
            "ui_system",
            "environment",
            "error",
            "glossary",
            "setup",
          ])
          .optional(),
        task: z.string().optional(),
        relation: z
          .enum([
            "relates_to",
            "depends_on",
            "supersedes",
            "implements",
            "contradicts",
            "example_of",
          ])
          .optional(),
        orphans: z.boolean().optional(),
        endpoints: z.boolean().optional(),
        limit: z.number().optional(),
      },
    },
    async ({ project, type, task, relation, orphans, endpoints, limit }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const p = new URLSearchParams({ project: picked.slug });
      if (type) p.set("type", type);
      if (task) p.set("task", task);
      if (relation) p.set("relation", relation);
      if (orphans) p.set("orphans", "true");
      if (endpoints) p.set("endpoints", "true");
      if (limit) p.set("limit", String(limit));
      const res = await api(`/api/agent/kb/query?${p.toString()}`);
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "propose_kb",
    {
      description:
        "Write a knowledge-base change linked to the current task. Most changes go live immediately, attributed to this task, and other developers' agents can find them at once; the reviewer sees them with the task and can revert them. Omit entryKey for a new entry; set it to change an existing one, and then baseVersion (the version you got from read_kb) is required: if the entry changed since, the write is refused with the current body so you can merge and resubmit. Changes to a convention, and any deprecation (deprecate: true with entryKey), are not live: they wait for a kb.approve holder. An interface entry must carry an ## Endpoints section, and a setup entry its four setup headings, or it is rejected. Set codePaths (globs such as apps/web/src/app/api/**) on interface, decision and setup entries to name the code they describe: a later task that changes a matching file must edit the entry or pass kbReconfirm at submit. A new entry must be connected to something before submit_for_review: a [[wikilink]] in its body or a link_kb edge.",
      inputSchema: {
        taskKey: z.string(),
        type: z.enum([
          "decision",
          "interface",
          "convention",
          "ui_system",
          "environment",
          "error",
          "glossary",
          "setup",
        ]),
        title: z.string(),
        body: z.string(),
        entryKey: z.string().optional(),
        baseVersion: z.number().int().positive().optional(),
        deprecate: z.boolean().optional(),
        diff: z.string().optional(),
        codePaths: z.array(z.string()).optional(),
      },
    },
    async ({ taskKey, type, title, body, entryKey, baseVersion, deprecate, diff, codePaths }) => {
      const res = await api("/api/agent/kb/proposals", {
        method: "POST",
        body: {
          taskKey,
          type,
          title,
          body,
          ...(entryKey ? { entryKey } : {}),
          ...(baseVersion !== undefined ? { baseVersion } : {}),
          ...(deprecate ? { deprecate } : {}),
          ...(diff ? { diff } : {}),
          ...(codePaths ? { codePaths } : {}),
        },
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "write_kb",
    {
      description:
        "Project Head or admin only (needs kb.approve). Writes a KB change outside any task: live at once and already reviewed, including conventions and deprecations. Omit entryKey for a new entry. To change an entry pass entryKey and the baseVersion you read with read_kb; on a version conflict, merge into the returned body and retry. deprecate: true with entryKey deprecates it. changeNote (3 to 500 characters) is recorded in the version history. Developers working a task use propose_kb instead. Editing a deprecated entry without deprecate: true keeps it deprecated; there is no way to reactivate one with this tool, use the web editor. Defaults to the current project.",
      inputSchema: {
        project: z.string().optional(),
        type: z.enum([
          "decision",
          "interface",
          "convention",
          "ui_system",
          "environment",
          "error",
          "glossary",
          "setup",
        ]),
        title: z.string(),
        body: z.string(),
        entryKey: z.string().optional(),
        baseVersion: z.number().int().positive().optional(),
        deprecate: z.boolean().optional(),
        changeNote: z.string(),
        codePaths: z.array(z.string()).optional(),
      },
    },
    async ({
      project,
      type,
      title,
      body,
      entryKey,
      baseVersion,
      deprecate,
      changeNote,
      codePaths,
    }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const res = await api("/api/agent/kb/write", {
        method: "POST",
        body: {
          project: picked.slug,
          type,
          title,
          body,
          changeNote,
          ...(entryKey ? { entryKey } : {}),
          ...(baseVersion !== undefined ? { baseVersion } : {}),
          ...(deprecate ? { deprecate } : {}),
          ...(codePaths ? { codePaths } : {}),
        },
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "read_kb",
    {
      description:
        "Read one knowledge base entry in full, plus its neighbourhood in the entry graph. Neighbours come back as key, title, relation and note only, never bodies: follow an edge with another read_kb call rather than guessing a new search. Defaults to the current project.",
      inputSchema: {
        key: z.string(),
        depth: z.number().int().min(1).max(3).optional(),
        project: z.string().optional(),
      },
    },
    async ({ key, depth, project }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const params = new URLSearchParams({ project: picked.slug, key });
      if (depth != null) params.set("depth", String(depth));
      const res = await api(`/api/agent/kb/entry?${params.toString()}`);
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  // Linked projects (A-225): read-only access to the KBs a system admin linked
  // to the current project, within the entry kinds each link shares.
  server.registerTool(
    "list_linked_projects",
    {
      description:
        "List the projects linked to the current project and which knowledge base entry kinds each one shares with it. Linked knowledge is read only: you can search and read it, never write it. Defaults to the current project.",
      inputSchema: { project: z.string().optional() },
    },
    async ({ project }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const res = await api(
        `/api/agent/linked/projects?project=${encodeURIComponent(picked.slug)}`,
      );
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "ask_linked_kb",
    {
      description:
        "Search the knowledge bases of projects linked to the current project, for example the backend's API decisions while you work on the mobile app. Returns key, title, type, the owning project slug and a snippet per hit, merged by relevance. Pass linked with a project slug to search only that one. Read a hit in full with read_linked_kb.",
      inputSchema: {
        question: z.string(),
        linked: z.string().optional(),
        project: z.string().optional(),
      },
    },
    async ({ question, linked, project }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const params = new URLSearchParams({ project: picked.slug, q: question });
      if (linked) params.set("linked", linked);
      const res = await api(`/api/agent/linked/search?${params.toString()}`);
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "read_linked_kb",
    {
      description:
        "Read one entry from a linked project's knowledge base in full, plus its neighbourhood within what that project shares. linked is the linked project's slug (from list_linked_projects or an ask_linked_kb hit). Read only.",
      inputSchema: {
        linked: z.string(),
        key: z.string(),
        depth: z.number().int().min(1).max(3).optional(),
        project: z.string().optional(),
      },
    },
    async ({ linked, key, depth, project }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const params = new URLSearchParams({ project: picked.slug, linked, key });
      if (depth != null) params.set("depth", String(depth));
      const res = await api(`/api/agent/linked/entry?${params.toString()}`);
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "linked_endpoints",
    {
      description:
        "List every HTTP endpoint a linked project documents in its interface entries (method, path, note and the entry it comes from). Use it to call another project's API correctly. Empty when that project does not share interface entries.",
      inputSchema: { linked: z.string(), project: z.string().optional() },
    },
    async ({ linked, project }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const params = new URLSearchParams({ project: picked.slug, linked });
      const res = await api(`/api/agent/linked/endpoints?${params.toString()}`);
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "link_kb",
    {
      description:
        "Connect two knowledge base entries. Unlike propose_kb this writes straight through, because an edge is cheap and reversible: use it freely as you learn how things relate. `note` says why they connect and is required. `targetKey` may name an entry you have only proposed and not yet had accepted; the link resolves when it lands. Requires kb.propose.",
      inputSchema: {
        sourceKey: z.string(),
        targetKey: z.string(),
        relation: z
          .enum([
            "relates_to",
            "depends_on",
            "supersedes",
            "implements",
            "contradicts",
            "example_of",
          ])
          .optional(),
        note: z.string(),
        taskKey: z.string().optional(),
        project: z.string().optional(),
      },
    },
    async ({ sourceKey, targetKey, relation, note, taskKey, project }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const res = await api("/api/agent/kb/links", {
        method: "POST",
        body: {
          sourceKey,
          targetKey,
          relation: relation ?? "relates_to",
          note,
          ...(taskKey ? { taskKey } : {}),
          project: picked.slug,
        },
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "unlink_kb",
    {
      description:
        "Remove a link you created with link_kb. Only agent-written links can be removed: links a person drew, and links that come from an entry's body text, are left alone. Requires kb.propose.",
      inputSchema: {
        sourceKey: z.string(),
        targetKey: z.string(),
        relation: z
          .enum([
            "relates_to",
            "depends_on",
            "supersedes",
            "implements",
            "contradicts",
            "example_of",
          ])
          .optional(),
        project: z.string().optional(),
      },
    },
    async ({ sourceKey, targetKey, relation, project }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const res = await api("/api/agent/kb/links", {
        method: "DELETE",
        body: {
          sourceKey,
          targetKey,
          relation: relation ?? "relates_to",
          project: picked.slug,
        },
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "draft_kb_context",
    {
      description:
        "Get the raw materials to draft KB proposals from your task's diff: the diff itself, the project's existing entries of every active type with their current version (send it as baseVersion when you edit one), and the drafter prompt. Draft proposals yourself and submit confirmed ones with propose_kb. Requires kb.propose.",
      inputSchema: { key: z.string() },
    },
    async ({ key }) => {
      const res = await api(`/api/agent/kb/draft-context?task=${encodeURIComponent(key)}`);
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "draft_kb_proposals",
    {
      description:
        "Optional: draft KB proposals from your task's diff server-side (only works when the project's optional ANTHROPIC_API_KEY path is on). Review the drafts, then submit confirmed ones with propose_kb yourself - this does not create proposals directly.",
      inputSchema: { key: z.string() },
    },
    async ({ key }) => {
      const res = await api("/api/agent/kb/draft-proposals", {
        method: "POST",
        body: { taskKey: key },
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  // --- Environment registry (A-037) ------------------------------------------

  server.registerTool(
    "register_env_var",
    {
      description:
        "Register an environment variable your task introduces, so it stops blocking submit_for_review. `environments` lists the environments it is required in.",
      inputSchema: {
        taskKey: z.string(),
        name: z.string(),
        description: z.string().optional(),
        isSecret: z.boolean().optional(),
        source: z.enum(["client", "devops", "generated"]).optional(),
        environments: z.array(z.string()).optional(),
      },
    },
    async ({ taskKey, name, description, isSecret, source, environments }) => {
      const res = await api("/api/agent/env/register", {
        method: "POST",
        body: {
          taskKey,
          name,
          ...(description ? { description } : {}),
          ...(isSecret === undefined ? {} : { isSecret }),
          ...(source ? { source } : {}),
          ...(environments ? { environments } : {}),
        },
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "ignore_env_name",
    {
      description:
        "Tell the env scanner to stop flagging a name for this project (a false positive, or a variable owned elsewhere). Needs a reason.",
      inputSchema: { taskKey: z.string(), name: z.string(), reason: z.string() },
    },
    async ({ taskKey, name, reason }) => {
      const res = await api("/api/agent/env/ignore", {
        method: "POST",
        body: { taskKey, name, reason },
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "submit_plan",
    {
      description:
        'Validate a project plan (milestones, tasks, conventions) and diff it against existing tasks. Every plan object is strict: an unknown key is an error naming it. Each task needs description, acceptanceCriteria, definitionOfDone, estimateHours, securityNotes and (unless type manual) agentPrompt; optional securityFlags, reviewLane:"human", testedBy (test task tempIds) and allowLarge. Manual steps take title, instructions, owner, accountOwner, proof, envVarName, reviewCheck and hours. readinessScore is not accepted: the server scores readiness. apply:false (default) is a dry run - review the diff and the summary (task count, manual work and hours, tasks that need a human reviewer and why, security-flagged tasks, total hours, dev and ui tasks with no test task, and a readiness score per task), then call again with apply:true (requires plan.write) to create/update the tasks, dependencies, env vars and KB entries. On a project that uses points (get_project_summary features.points), every new task must be priceable: give it manualEffort and agentEffort (1 to 5) or points, otherwise it is rejected. On a project without points, effort and points are ignored. On a project\'s first plan every kbSeed and convention must [[wikilink]] another seed or convention (the KB concept map), or the plan is rejected; later plans return kb_warnings for unconnected seeds and dangling links instead. On a project with a linked repo, a task may set ciFoundation:true (the CI foundation task: it adds .serenedge/ci.json, a local CI command and a GitHub workflow; it is always a deploy task and a CI change) or ciChange:true (a task that changes the CI files). A task whose description, agentPrompt, acceptanceCriteria, definitionOfDone or manual steps name a CI file (.serenedge/, .github/workflows/ or a ci.json files entry) is planned as a CI change unless it sets ciChange:false, and ci_warnings lists each such task. ciFoundation applies only to new tasks; ciChange can be turned on by an update but never off. A person reviews and merges such tasks. The first plan must have exactly one ciFoundation task, and on apply every other new task depends on it, so it must not depend on a task of the same plan; a later plan is rejected the same way while the target branch has no .serenedge/ci.json and no open foundation task exists. To plan the work for a client revision request, pass revision (e.g. REV-3, needs revision.plan): the new tasks are then created as revision tasks paid from the revision budget (revision points), and the request moves to planned. A revision plan may only add new tasks. Defaults to the current project.',
      inputSchema: {
        project: z.string().optional(),
        plan: z.any(),
        apply: z.boolean().optional(),
        revision: z.string().optional(),
      },
    },
    async ({ project, plan, apply, revision }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const res = await api("/api/agent/plan", {
        method: "POST",
        body: {
          project: picked.slug,
          plan,
          apply: apply ?? false,
          ...(revision ? { revision } : {}),
        },
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "draft_tasks_context",
    {
      description:
        "Get the raw materials to draft plan-schema tasks from a description: project conventions, the closest KB entries, an example plan, and the drafter prompt. Draft the tasks yourself, then call submit_plan with apply:false to preview and apply:true once approved. Requires task.create. Defaults to the current project.",
      inputSchema: { project: z.string().optional(), intent: z.string() },
    },
    async ({ project, intent }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const res = await api("/api/agent/draft-tasks-context", {
        method: "POST",
        body: { project: picked.slug, intent },
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "get_risk_context",
    {
      description:
        "Compute a fresh risk summary (stale in-review tasks, the longest blocked chain, overdue tasks, KB entries that may be out of date) and get a prompt to write a short narrative from it. Write the narrative yourself, then call submit_risk_narrative. Requires plan.write. Defaults to the current project.",
      inputSchema: { project: z.string().optional() },
    },
    async ({ project }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const res = await api(`/api/agent/risk/context?project=${encodeURIComponent(picked.slug)}`);
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "submit_risk_narrative",
    {
      description:
        "Post the narrative you wrote for a risk summary (from get_risk_context's summaryId) back to the platform.",
      inputSchema: { summaryId: z.string(), narrative: z.string() },
    },
    async ({ summaryId, narrative }) => {
      const res = await api(`/api/agent/risk/${encodeURIComponent(summaryId)}`, {
        method: "POST",
        body: { narrative },
      });
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "get_revision",
    {
      description:
        "Read a client revision request by key (e.g. REV-3), so you can plan the tasks it needs. Requires revision.plan. Reads it from the current project unless you pass a project slug.",
      inputSchema: { project: z.string().optional(), key: z.string() },
    },
    async ({ project, key }) => {
      const picked = pickProject(project);
      if ("error" in picked) return errorResult(picked.error);
      const res = await api(
        `/api/agent/revisions/${encodeURIComponent(key)}?project=${encodeURIComponent(picked.slug)}`,
      );
      return res.ok ? textResult(res.data) : errorResult(res.error);
    },
  );

  server.registerTool(
    "list_my_projects",
    {
      description:
        "Every open SerenEdge project you can work in (completed projects are closed to the CLI), with your roles and open task count. The one mapped to this repo is marked `current`.",
      inputSchema: {},
    },
    async () => {
      const c = ctx();
      if ("error" in c) return errorResult(c.error);
      const res = await fetchProjects(c);
      if (!res.ok) return errorResult(res.error);
      // The spread passes roles and open_tasks through, as the tool
      // description promises.
      // A completed project is closed to the CLI, so it is no longer in the
      // list. A repo can still be mapped to one: say so instead of showing it
      // as current.
      const stillOpen = c.project !== null && res.projects.some((p) => p.slug === c.project);
      return textResult({
        current: stillOpen ? c.project : null,
        ...(c.project && !stillOpen
          ? {
              note: `This repo is mapped to "${c.project}", which is completed or no longer available to you, so it is closed to the CLI. Pick another project with switch_project.`,
            }
          : {}),
        projects: res.projects.map((p) => ({ ...p, current: p.slug === c.project })),
      });
    },
  );

  server.registerTool(
    "switch_project",
    {
      description:
        "Map this repo to a SerenEdge project. Takes effect on the next tool call, no reconnect needed.",
      inputSchema: { slug: z.string() },
    },
    async ({ slug }) => {
      const c = ctx();
      if ("error" in c) return errorResult(c.error);
      const res = await fetchProjects(c);
      if (!res.ok) return errorResult(res.error);
      const valid = res.projects.map((p) => p.slug);
      if (!valid.includes(slug)) {
        return errorResult(
          `You are not a member of "${slug}". Your projects: ${valid.join(", ") || "(none)"}.`,
        );
      }
      writeProject(slug);
      return textResult({ current: slug, switched: true });
    },
  );

  server.registerTool(
    "serenedge_status",
    {
      description:
        "Whether this machine is signed in, as whom, and which project this repo maps to. Also this CLI's version against the server's minimum: when upToDate is false, tell the user the update line (run serenedge self-update and restart the agent session), because other tools are refused until then.",
      inputSchema: {},
    },
    async () => {
      const c = ctx();
      if ("error" in c) {
        return textResult({ signedIn: false, reason: c.error, cliVersion: clientInfo.version });
      }
      // `/api/agent/me` answers any CLI version (A-298), so this works for an
      // old CLI too and is how it learns it must update.
      const me = await callApi(c, "/api/agent/me", undefined, onAuthResult, clientInfo);
      const server = me.ok
        ? (me.data as { minCliVersion?: string; upToDate?: boolean; updateMessage?: string })
        : null;
      // Never include the token.
      return textResult({
        // A 401 here means the stored token is dead, not that the host is down.
        signedIn: me.ok || me.error !== NOT_SIGNED_IN,
        url: c.url,
        user: c.user,
        project: c.project,
        cliVersion: clientInfo.version,
        minCliVersion: server?.minCliVersion ?? null,
        upToDate: typeof server?.upToDate === "boolean" ? server.upToDate : null,
        ...(server?.upToDate === false && server.updateMessage
          ? { update: server.updateMessage }
          : {}),
        ...(me.ok ? {} : { versionCheck: me.error }),
      });
    },
  );

  return server;
}

/** Entry point for `serenedge mcp`: serve the tools over stdio. */
export async function startStdioServer(
  resolve: ContextResolver,
  writeProject: ProjectWriter,
  onAuthResult: AuthResultWriter | undefined,
  clientInfo: ClientInfo,
): Promise<void> {
  const server = buildServer(resolve, writeProject, onAuthResult, clientInfo);
  await server.connect(new StdioServerTransport());
}
