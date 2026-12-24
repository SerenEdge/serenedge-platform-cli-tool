import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentFetch } from "./api.js";
import {
  type CliConfig,
  currentProject,
  readConfig,
  recordAuthResult,
  rulesDir,
} from "./config.js";

/**
 * `serenedge rules` (A-356): the project rules of the project this repo maps
 * to, as text for an agent. The plugin's SessionStart hook runs it with
 * `--hook`, where it must never fail, never wait long and print nothing in a
 * repo that has no project.
 *
 * The last text the server gave is kept beside config.json for the time the
 * server cannot be reached. It is removed as soon as the server says this
 * person or this machine has no access.
 */

/** The hook has 10 seconds in all; this leaves room for starting Node. */
export const RULES_TIMEOUT_MS = 4000;

type SavedRules = { url: string; project: string; text: string; savedAt: string };

export type RulesResult =
  | { state: "unmapped" | "not_signed_in" | "none" }
  | { state: "no_access"; message: string }
  | { state: "fresh"; text: string }
  | { state: "saved"; text: string; savedAt: string }
  | { state: "unavailable" };

function savedPath(url: string, project: string): string {
  const name = createHash("sha256").update(`${url}\n${project}`).digest("hex").slice(0, 32);
  return join(rulesDir(), `${name}.json`);
}

function save(path: string, saved: SavedRules): void {
  try {
    mkdirSync(rulesDir(), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(saved)}\n`, { mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // Windows: the folder under APPDATA is already private to the user.
    }
    renameSync(tmp, path);
  } catch {
    // Without a saved copy the next offline session says so.
  }
}

function drop(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // Nothing else to do.
  }
}

function readSaved(path: string, url: string, project: string): SavedRules | null {
  try {
    const saved = JSON.parse(readFileSync(path, "utf8")) as Partial<SavedRules>;
    if (saved.url !== url || saved.project !== project) return null;
    if (typeof saved.text !== "string" || typeof saved.savedAt !== "string") return null;
    if (Number.isNaN(Date.parse(saved.savedAt))) return null;
    return saved as SavedRules;
  } catch {
    return null;
  }
}

export async function loadRules(opts: {
  cwd: string;
  timeoutMs?: number;
  config?: CliConfig | null;
}): Promise<RulesResult> {
  const config = opts.config === undefined ? readConfig() : opts.config;
  if (!config) return { state: "not_signed_in" };
  const project = currentProject(opts.cwd);
  if (!project) return { state: "unmapped" };
  const url = config.url.replace(/\/$/, "");
  const path = savedPath(url, project);

  try {
    const res = await agentFetch(
      `${url}/api/agent/kb/rules?project=${encodeURIComponent(project)}`,
      {
        headers: { authorization: `Bearer ${config.token}` },
        signal: AbortSignal.timeout(opts.timeoutMs ?? RULES_TIMEOUT_MS),
      },
    );
    const body = (await res.json().catch(() => null)) as {
      text?: unknown;
      error?: unknown;
    } | null;
    if (res.ok && body && (typeof body.text === "string" || body.text === null)) {
      recordAuthResult(true);
      if (!body.text) {
        drop(path);
        return { state: "none" };
      }
      save(path, { url, project, text: body.text, savedAt: new Date().toISOString() });
      return { state: "fresh", text: body.text };
    }
    // Only the platform's own JSON answer takes the copy away: a proxy also
    // says 404 while the server restarts.
    if ([401, 403, 404].includes(res.status) && typeof body?.error === "string") {
      if (res.status === 401) recordAuthResult(false);
      drop(path);
      return { state: "no_access", message: body.error };
    }
  } catch {
    // Unreachable, too slow, or not JSON: use the saved copy.
  }
  const saved = readSaved(path, url, project);
  return saved
    ? { state: "saved", text: saved.text, savedAt: saved.savedAt }
    : { state: "unavailable" };
}

function savedNotice(savedAt: string): string {
  const when = `${new Date(savedAt).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  return `SerenEdge could not be reached. These are the project rules saved on ${when}; they may be out of date. Follow them, and read them again with get_project_rules when SerenEdge is back.`;
}

/** What the session hook prints: only what an agent must know. */
export function hookText(result: RulesResult): string {
  if (result.state === "fresh") return result.text;
  if (result.state === "saved") return `${savedNotice(result.savedAt)}\n\n${result.text}`;
  if (result.state === "unavailable") {
    return "SerenEdge: the project rules could not be loaded and there is no saved copy. Tell the user, and call get_project_rules before you start work.";
  }
  return "";
}

/** What a person sees when they run `serenedge rules`. */
export function rulesText(result: RulesResult): string {
  switch (result.state) {
    case "not_signed_in":
      return "Not signed in. Run `serenedge login`.";
    case "unmapped":
      return "No project mapped to this repo. Run `serenedge project use <slug>`.";
    case "none":
      return "This project has no project rules yet.";
    case "no_access":
      return `No project rules: ${result.message}`;
    default:
      return hookText(result);
  }
}

export async function rulesCmd(opts: { hook?: boolean }): Promise<void> {
  const result = await loadRules({ cwd: process.cwd() });
  const text = opts.hook ? hookText(result) : rulesText(result);
  // Leave at once: an open connection must not keep a session waiting.
  process.stdout.write(text ? `${text}\n` : "", () => process.exit(0));
}
