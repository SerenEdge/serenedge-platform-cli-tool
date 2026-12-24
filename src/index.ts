import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import * as p from "@clack/prompts";
import { cliTooOldMessage } from "./cli-version.js";
import { Command } from "commander";
import {
  AGENT_NAMES,
  isJsonAgent,
  type JsonAgent,
  mcpConfigPath,
  mcpSnippet,
  mergeMcpServer,
  resolveAgent,
} from "./agents.js";
import { agentFetch, cliVersion, PACKAGE_ROOT } from "./api.js";
import { runCi } from "./ci.js";
import {
  clearConfig,
  clearSavedRules,
  configDir,
  configForLogin,
  configLocation,
  currentProject,
  readConfig,
  recordAuthResult,
  recordMinCliVersion,
  repoRoot,
  setCurrentProject,
  writeConfig,
} from "./config.js";
import {
  applyRepoBlock,
  REPO_BLOCK_VERSION,
  renderRepoBlock,
  repoBlockState,
} from "./repo-block.js";
import { rulesCmd } from "./rules.js";
import { buildStatus } from "./status.js";
import { detectSuperpowers, SUPERPOWERS_INSTALL } from "./superpowers.js";

const PLUGINS_DIR = join(PACKAGE_ROOT, "plugins");

/**
 * Records what an authenticated response says about the stored token, so
 * `status --offline` (and the local-only session hook) can report a revoked
 * token instead of claiming the machine is signed in. Only 401 and success
 * carry that information; any other status leaves the flag alone, and so does
 * a `--url` override: another host's 401 says nothing about the token stored
 * for the host the user is signed in to.
 */
function noteAuth(res: Response, base: string, configUrl: string): void {
  if (base.replace(/\/$/, "") !== configUrl.replace(/\/$/, "")) return;
  if (res.status === 401) recordAuthResult(false);
  else if (res.ok) recordAuthResult(true);
}

const DEFAULT_URL = process.env.SERENEDGE_URL ?? "https://platform.serenedge.com";

function openBrowser(url: string): void {
  const cmd =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
  } catch {
    // best effort; the user can open the URL by hand
  }
}

type DeviceCodeResponse = {
  device_code: string;
  user_code: string;
  verification_url: string;
  expires_in: number;
  interval: number;
};

async function login(opts: { url?: string }): Promise<void> {
  const url = (opts.url ?? DEFAULT_URL).replace(/\/$/, "");
  p.intro("serenedge login");

  const codeRes = await agentFetch(`${url}/api/device/code`, { method: "POST" });
  if (!codeRes.ok) {
    p.cancel(`Could not reach ${url} (${codeRes.status})`);
    process.exit(1);
  }
  const code = (await codeRes.json()) as DeviceCodeResponse;

  const verifyUrl = `${code.verification_url}?code=${encodeURIComponent(code.user_code)}`;
  p.note(`${verifyUrl}\n\nCode: ${code.user_code}`, "Open this page and approve the device");
  openBrowser(verifyUrl);

  const spin = p.spinner();
  spin.start("Waiting for approval");
  const deadline = Date.now() + code.expires_in * 1000;
  while (Date.now() < deadline) {
    await sleep(code.interval * 1000);
    const tokenRes = await agentFetch(`${url}/api/device/token`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-device-name": deviceName() },
      body: JSON.stringify({ device_code: code.device_code }),
    });
    const body = (await tokenRes.json().catch(() => ({}))) as {
      access_token?: string;
      error?: string;
    };
    if (tokenRes.ok && body.access_token) {
      // Cache the user so `status --offline` can name them without a request.
      let user: { name: string | null; email: string } | null = null;
      try {
        const meRes = await agentFetch(`${url}/api/agent/me`, {
          headers: { authorization: `Bearer ${body.access_token}` },
        });
        if (meRes.ok) ({ user } = (await meRes.json()) as { user: typeof user });
      } catch {
        // Not fatal: status without --offline re-checks against the server.
      }
      // configForLogin carries the existing per-repo project map forward, so
      // a re-login does not unmap every repo on the machine.
      clearSavedRules();
      writeConfig(configForLogin({ url, token: body.access_token, user }));
      spin.stop("Approved");
      p.outro(`Signed in. Token stored at ${configLocation()}`);
      return;
    }
    if (body.error && body.error !== "authorization_pending") {
      spin.stop("Failed");
      p.cancel(body.error === "expired_token" ? "The code expired. Run login again." : body.error);
      process.exit(1);
    }
  }
  spin.stop("Timed out");
  p.cancel("The code expired. Run login again.");
  process.exit(1);
}

function deviceName(): string {
  const host = process.env.HOSTNAME || process.env.COMPUTERNAME || "cli";
  return `serenedge CLI (${host})`;
}

async function whoami(): Promise<void> {
  const config = readConfig();
  if (!config) {
    console.error("Not signed in. Run `serenedge login`.");
    process.exit(1);
  }
  const res = await agentFetch(`${config.url}/api/agent/me`, {
    headers: { authorization: `Bearer ${config.token}` },
  });
  noteAuth(res, config.url, config.url);
  if (res.status === 401) {
    console.error("Token rejected. Run `serenedge login` again.");
    process.exit(1);
  }
  if (!res.ok) {
    console.error(`Request failed (${res.status})`);
    process.exit(1);
  }
  const { user, updateMessage } = (await res.json()) as {
    user: { email: string; name: string | null; username: string | null } | null;
    updateMessage?: string;
  };
  if (!user) {
    console.error("No user for this token.");
    process.exit(1);
  }
  console.log(user.name ?? (user.username ? `@${user.username}` : user.email));
  console.log(user.email);
  // `/api/agent/me` answers an old CLI too, and says so (A-298).
  if (updateMessage) console.error(updateMessage);
}

async function envCheck(opts: { project?: string; env?: string; url?: string }): Promise<void> {
  const config = readConfig();
  if (!config) {
    console.error("Not signed in. Run `serenedge login`.");
    process.exit(1);
  }
  if (!opts.project || !opts.env) {
    console.error("Usage: serenedge env check --project <slug> --env <name>");
    process.exit(1);
  }
  const base = (opts.url ?? config.url).replace(/\/$/, "");
  const res = await agentFetch(
    `${base}/api/agent/env/required?project=${encodeURIComponent(opts.project)}&env=${encodeURIComponent(
      opts.env,
    )}`,
    { headers: { authorization: `Bearer ${config.token}` } },
  );
  noteAuth(res, base, config.url);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    console.error(body.error ?? `Request failed (${res.status})`);
    process.exit(1);
  }
  const { required } = (await res.json()) as { required: string[] };
  // Names only; this command never receives or prints values.
  const missing = required.filter((name) => !process.env[name]);
  console.log(
    `${opts.project} / ${opts.env}: ${required.length} required variable(s), ${missing.length} missing from this shell.`,
  );
  for (const name of missing) console.log(`  missing: ${name}`);
  if (missing.length > 0) process.exit(1);
}

function logout(): void {
  const removed = clearConfig();
  console.log(removed ? "Signed out." : "Was not signed in.");
}

async function updateCmd(id: string, opts: { set?: string; url?: string }): Promise<void> {
  const config = readConfig();
  if (!config) {
    console.error("Not signed in. Run `serenedge login`.");
    process.exit(1);
  }
  const base = (opts.url ?? config.url).replace(/\/$/, "");
  const endpoint = `${base}/api/agent/updates/${encodeURIComponent(id)}`;
  const authHeader = { authorization: `Bearer ${config.token}` };

  if (opts.set !== undefined) {
    const body = opts.set === "-" ? readFileSync(0, "utf8") : readFileSync(opts.set, "utf8");
    const res = await agentFetch(endpoint, {
      method: "POST",
      headers: { ...authHeader, "content-type": "application/json" },
      body: JSON.stringify({ body }),
    });
    noteAuth(res, base, config.url);
    const json = (await res.json().catch(() => ({}))) as { error?: string; title?: string };
    if (!res.ok) {
      console.error(json.error ?? `Request failed (${res.status})`);
      process.exit(1);
    }
    console.log(
      `Updated draft "${json.title}". Review and publish it from the project Updates tab.`,
    );
    return;
  }

  const res = await agentFetch(endpoint, { headers: authHeader });
  noteAuth(res, base, config.url);
  const json = (await res.json().catch(() => ({}))) as {
    error?: string;
    title?: string;
    body?: string;
    periodStart?: string | null;
    periodEnd?: string | null;
    published?: boolean;
  };
  if (!res.ok) {
    console.error(json.error ?? `Request failed (${res.status})`);
    process.exit(1);
  }
  if (json.published) {
    console.log(`"${json.title}" is already published and cannot be rewritten.`);
    return;
  }
  console.log(`# ${json.title}`);
  if (json.periodStart && json.periodEnd) {
    console.log(`Period: ${json.periodStart} to ${json.periodEnd}`);
  }
  console.log("");
  console.log(json.body ?? "");
  console.log("");
  console.log("--- Rewrite the draft above in plain, friendly client language: short");
  console.log("--- paragraphs, no task keys, no internal jargon. Then post it back with:");
  console.log(`---   serenedge update ${id} --set <file>   (or --set - to read stdin)`);
}

async function mcp(): Promise<void> {
  // NOT_SIGNED_IN is shared with the MCP server so a missing token and a
  // rejected one read identically to the agent.
  const { NOT_SIGNED_IN, startStdioServer } = await import("./mcp/index.js");
  const cwd = process.cwd();
  await startStdioServer(
    () => {
      const config = readConfig();
      if (!config) {
        return { error: NOT_SIGNED_IN };
      }
      return {
        url: config.url,
        token: config.token,
        project: currentProject(cwd),
        user: config.user?.name ?? config.user?.email ?? null,
      };
    },
    (slug) => {
      setCurrentProject(cwd, slug);
    },
    // The MCP server never touches config.json itself; it reports the outcome
    // and the CLI records it, the same separation as the project writer above.
    (ok) => {
      recordAuthResult(ok);
    },
    // One version source: the MCP server ships in this bundle (A-298).
    { version: cliVersion(), onMinCliVersion: recordMinCliVersion },
  );
}

async function statusCmd(opts: { json?: boolean; offline?: boolean }): Promise<void> {
  const payload = await buildStatus({
    cwd: process.cwd(),
    offline: opts.offline === true,
    superpowers: opts.offline ? undefined : detectSuperpowers,
  });
  if (opts.json) {
    console.log(JSON.stringify(payload));
    return;
  }
  if (!payload.signedIn) {
    // `unreachable` is not a sign-in problem: the stored token is untouched
    // and a re-login would only fail against the same unreachable host.
    if (payload.state === "unreachable") {
      console.log(`${payload.url} is unreachable from this machine.`);
      console.log("The stored token is unchanged. Try again once the host is back.");
      return;
    }
    if (payload.state === "token_rejected") {
      console.log(`The stored token was rejected by ${payload.url}.`);
      console.log("Run `serenedge login` again.");
      return;
    }
    console.log("Not signed in. Run `serenedge login`.");
    return;
  }
  const who = payload.user?.name ?? payload.user?.email ?? "unknown user";
  console.log(`Signed in as ${who} at ${payload.url}`);
  console.log(payload.project ? `Project: ${payload.project}` : "No project mapped to this repo.");
  printVersions(payload);
  if (payload.superpowers === "missing") {
    console.log(`Superpowers plugin: missing. Install it with \`${SUPERPOWERS_INSTALL}\`.`);
  }
}

/** Both versions, and the self-update line when this CLI is too old (A-298). */
function printVersions(payload: {
  cliVersion: string;
  minCliVersion: string | null;
  upToDate: boolean | null;
}): void {
  console.log(
    `CLI version: ${payload.cliVersion} (server minimum: ${payload.minCliVersion ?? "unknown"})`,
  );
  if (payload.upToDate === false && payload.minCliVersion) {
    console.log(cliTooOldMessage(payload.cliVersion, payload.minCliVersion));
  }
}

/** Shape of one entry from `GET /api/agent/projects` (A-080). */
type AgentProject = {
  slug: string;
  name: string;
  status: string;
  roles: string[];
  open_tasks: number;
};

async function fetchProjects(): Promise<AgentProject[]> {
  const config = readConfig();
  if (!config) {
    console.error("Not signed in. Run `serenedge login`.");
    process.exit(1);
  }
  const res = await agentFetch(`${config.url.replace(/\/$/, "")}/api/agent/projects`, {
    headers: { authorization: `Bearer ${config.token}` },
  });
  noteAuth(res, config.url, config.url);
  if (!res.ok) {
    // A 426 (CLI too old) says to self-update in `error`; show it as is.
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    console.error(
      res.status === 426 && body.error ? body.error : `Could not list projects (${res.status})`,
    );
    process.exit(1);
  }
  const { projects } = (await res.json()) as { projects: AgentProject[] };
  return projects;
}

async function projectsCmd(opts: { json?: boolean }): Promise<void> {
  const projects = await fetchProjects();
  const current = currentProject(process.cwd());
  if (opts.json) {
    console.log(JSON.stringify({ current, projects }));
    return;
  }
  if (projects.length === 0) {
    console.log("You are not a member of any project.");
    return;
  }
  for (const p of projects) {
    const mark = p.slug === current ? "*" : " ";
    const roles = p.roles.length > 0 ? ` [${p.roles.join(", ")}]` : "";
    console.log(`${mark} ${p.slug}  ${p.name}${roles}  ${p.open_tasks} open`);
  }
}

async function projectUseCmd(slug: string): Promise<void> {
  const projects = await fetchProjects();
  const valid = projects.map((p) => p.slug);
  if (!valid.includes(slug)) {
    console.error(
      `You are not a member of "${slug}". Your projects: ${valid.join(", ") || "(none)"}.`,
    );
    process.exit(1);
  }
  const key = setCurrentProject(process.cwd(), slug);
  console.log(`${key} -> ${slug}`);
}

function projectShowCmd(opts: { json?: boolean }): void {
  const current = currentProject(process.cwd());
  if (opts.json) {
    console.log(JSON.stringify({ current }));
    return;
  }
  console.log(current ?? "No project mapped to this repo. Run `serenedge project use <slug>`.");
}

/** The files `repo init` manages, and the template each one gets (A-200). */
const REPO_BLOCK_FILES = [
  { file: "CLAUDE.md", template: "claude" },
  // AGENTS.md is read by Codex, Cursor, opencode, Windsurf and Copilot.
  { file: "AGENTS.md", template: "codex" },
  { file: "GEMINI.md", template: "codex" },
  { file: join(".github", "copilot-instructions.md"), template: "codex" },
] as const;

function repoTemplate(name: string): string {
  return readFileSync(join(PACKAGE_ROOT, "templates", `repo-block.${name}.md`), "utf8");
}

/**
 * Writes or refreshes the SerenEdge block in CLAUDE.md and AGENTS.md at the
 * git root. Head-only as a convenience: the real control is that only the
 * Head commits it to the default branch.
 */
async function repoInitCmd(opts: { project?: string; dryRun?: boolean }): Promise<void> {
  const config = readConfig();
  if (!config) {
    console.error("Not signed in. Run `serenedge login`.");
    process.exit(1);
  }
  const cwd = process.cwd();
  const root = repoRoot(cwd);
  if (!root) {
    console.error("Run this inside a git repository.");
    process.exit(1);
  }
  const slug = opts.project ?? currentProject(cwd);
  if (!slug) {
    console.error(
      "This repo is not mapped to a project. Run `serenedge project use <slug>` first, or pass --project.",
    );
    process.exit(1);
  }
  const base = config.url.replace(/\/$/, "");
  const res = await agentFetch(`${base}/api/agent/projects/${encodeURIComponent(slug)}/summary`, {
    headers: { authorization: `Bearer ${config.token}` },
  });
  noteAuth(res, config.url, config.url);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    console.error(
      res.status === 426 && body.error
        ? body.error
        : `Could not load project "${slug}" (${res.status})`,
    );
    process.exit(1);
  }
  const { project } = (await res.json()) as {
    project: { slug: string; name: string; key: string; can_plan_write: boolean };
  };
  if (!project.can_plan_write) {
    console.error("Only an Owner can initialise this repo.");
    process.exit(1);
  }

  const vars = { name: project.name, key: project.key, slug: project.slug, url: base };
  const done: Record<string, string> = {
    create: "created",
    append: "added the SerenEdge block",
    replace: "updated the SerenEdge block",
  };
  let failed = false;
  let changed = false;
  for (const { file, template } of REPO_BLOCK_FILES) {
    const path = join(root, file);
    const existing = existsSync(path) ? readFileSync(path, "utf8") : null;
    const result = applyRepoBlock(existing, renderRepoBlock(repoTemplate(template), vars));
    if ("error" in result) {
      console.error(`${file} ${result.error}`);
      failed = true;
      continue;
    }
    if (result.action === "unchanged") {
      console.log(`${file}: already up to date`);
      continue;
    }
    changed = true;
    if (opts.dryRun) {
      console.log(`${file}: would ${result.action}`);
      continue;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, result.next);
    console.log(`${file}: ${done[result.action]}`);
  }
  if (opts.dryRun && changed) {
    console.log(`\n${renderRepoBlock(repoTemplate("claude"), vars)}`);
  }
  if (failed) process.exit(1);
  if (changed && !opts.dryRun) {
    console.log(
      "\nCommit CLAUDE.md and AGENTS.md to the default branch so every developer's agent loads them.",
    );
  }
}

/** The SerenEdge commands need superpowers; say how to get it, never install it. */
function noteSuperpowers(): void {
  if (detectSuperpowers() === "missing") {
    console.log("\nThe SerenEdge commands need the superpowers plugin. Install it with:");
    console.log(`  ${SUPERPOWERS_INSTALL}`);
  }
}

function repoStatusCmd(opts: { json?: boolean }): void {
  const root = repoRoot(process.cwd());
  if (!root) {
    console.error("Run this inside a git repository.");
    process.exit(1);
  }
  const files = Object.fromEntries(
    REPO_BLOCK_FILES.map(({ file }) => {
      const path = join(root, file);
      return [file, repoBlockState(existsSync(path) ? readFileSync(path, "utf8") : null)];
    }),
  );
  if (opts.json) {
    console.log(JSON.stringify({ version: REPO_BLOCK_VERSION, files }));
    return;
  }
  for (const [file, state] of Object.entries(files)) console.log(`${file}: ${state}`);
}

function registerMcpServer(): void {
  // Windows: a bare `spawn("serenedge")` is ENOENT (pnpm's global bin holds
  // serenedge.CMD, and Node 20+ refuses to spawn a .CMD without a shell), so
  // the registered command goes through cmd /c.
  const args =
    process.platform === "win32"
      ? ["mcp", "add", "-s", "user", "serenedge", "--", "cmd", "/c", "serenedge", "mcp"]
      : ["mcp", "add", "-s", "user", "serenedge", "--", "serenedge", "mcp"];

  const added = spawnSync("claude", args, { stdio: "inherit" });
  if (added.status === 0) {
    console.log("Registered the serenedge MCP server under user scope.");
    console.log("Restart Claude Code (or reconnect it from /mcp) before the tools appear.");
    return;
  }
  console.log("\nCould not register the MCP server. Run this yourself:");
  console.log(`  claude ${args.join(" ")}`);
}

/**
 * Replaces the installed command pack with the shipped one, so a file deleted
 * from the plugin does not survive an upgrade (`cpSync` over the existing
 * directory only ever adds and overwrites: that is how a renamed
 * `hooks/session-start.cmd` outlived a reinstall).
 *
 * Everything under the target is copied from `plugins/claude-code`, so
 * replacing it wholesale loses nothing the user wrote. The swap is two
 * renames inside one directory with a fixed-name backup, and a kill between
 * them is recovered on the next run by the restore below, so an interrupted
 * install never leaves the user with no plugin.
 */
function installPluginFiles(source: string, target: string): void {
  const incoming = `${target}.incoming`;
  const previous = `${target}.previous`;

  // Recover an install that was killed between the two renames.
  if (!existsSync(target) && existsSync(previous)) renameSync(previous, target);

  rmSync(incoming, { recursive: true, force: true });
  cpSync(source, incoming, { recursive: true });
  rmSync(previous, { recursive: true, force: true });
  if (existsSync(target)) renameSync(target, previous);
  try {
    renameSync(incoming, target);
  } catch (error) {
    // Put the working copy back rather than leaving the user with nothing.
    if (!existsSync(target) && existsSync(previous)) renameSync(previous, target);
    throw error;
  }
  rmSync(previous, { recursive: true, force: true });
}

function installClaudeCode(): void {
  const source = join(PLUGINS_DIR, "claude-code");
  if (!existsSync(source)) {
    console.error(`Plugin files not found at ${source}`);
    process.exit(1);
  }
  const target = join(configDir(), "plugins", "claude-code");
  mkdirSync(dirname(target), { recursive: true });
  installPluginFiles(source, target);
  console.log(`Copied the SerenEdge command pack to ${target}`);

  const added = spawnSync("claude", ["plugin", "marketplace", "add", target], {
    stdio: "inherit",
  });
  if (added.status === 0) {
    const installed = spawnSync("claude", ["plugin", "install", "serenedge@serenedge", "-y"], {
      stdio: "inherit",
    });
    if (installed.status === 0) {
      console.log("Registered the plugin with Claude Code.");
      registerMcpServer();
      noteSuperpowers();
      return;
    }
  }
  console.log("\nRun these to finish (Claude Code was not on PATH or a command failed):");
  console.log(`  claude plugin marketplace add ${target}`);
  console.log("  claude plugin install serenedge@serenedge");
  registerMcpServer();
  noteSuperpowers();
}

function installCodex(): void {
  const configToml = join(homedir(), ".codex", "config.toml");
  const block = readFileSync(join(PLUGINS_DIR, "codex", "config.toml"), "utf8").trim();
  mkdirSync(dirname(configToml), { recursive: true });
  const current = existsSync(configToml) ? readFileSync(configToml, "utf8") : "";
  if (current.includes("[mcp_servers.serenedge]")) {
    console.log(`${configToml} already has the serenedge MCP server.`);
  } else {
    writeFileSync(configToml, `${current.trimEnd()}\n\n${block}\n`);
    console.log(`Added the serenedge MCP server to ${configToml}`);
  }
  console.log(
    "\nThe workflow instructions live in your repo's AGENTS.md. Your Owner writes them with `serenedge repo init`; check with `serenedge repo status`.",
  );
}

function installJsonAgent(agent: JsonAgent): void {
  const path = mcpConfigPath(agent, homedir(), process.platform, process.env.APPDATA);
  const existing = existsSync(path) ? readFileSync(path, "utf8") : null;
  const result = mergeMcpServer(agent, existing, process.platform);
  if ("error" in result) {
    console.error(`${path} ${result.error}`);
    console.log("Add this entry to it yourself:");
    console.log(mcpSnippet(agent, process.platform));
    process.exit(1);
  }
  if (result.action === "present") {
    console.log(`${path} already has the serenedge MCP server.`);
  } else {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, result.next);
    console.log(`Added the serenedge MCP server to ${path}`);
  }
  console.log(
    "\nRestart the agent so it picks up the server. The workflow instructions live in your repo (AGENTS.md, GEMINI.md, .github/copilot-instructions.md). Your Owner writes them with `serenedge repo init`; check with `serenedge repo status`.",
  );
}

function install(input: string): void {
  const agent = resolveAgent(input);
  if (agent === "claude-code") {
    installClaudeCode();
  } else if (agent === "codex") {
    installCodex();
  } else if (agent && isJsonAgent(agent)) {
    installJsonAgent(agent);
  } else {
    console.error(`Unknown agent "${input}". Try ${AGENT_NAMES.join(", ")}.`);
    process.exit(1);
  }
}

/** Pull, reinstall and rebuild the checkout this CLI was built from. Only works for a git clone; other layouts get a pointer to the docs. */
function selfUpdate() {
  let root = PACKAGE_ROOT;
  while (!existsSync(join(root, ".git")) && dirname(root) !== root) root = dirname(root);
  if (!existsSync(join(root, ".git"))) {
    console.error(
      "This copy of serenedge is not a git clone, so it cannot update itself. Re-clone https://github.com/SerenEdge/serenedge-platform-cli-tool and rebuild.",
    );
    process.exit(1);
  }
  const shell = process.platform === "win32";
  const steps: [string, string[]][] = [
    ["git", ["pull", "--ff-only"]],
    ["pnpm", ["install"]],
    ["pnpm", ["build"]],
  ];
  for (const [cmd, args] of steps) {
    console.log(`> ${cmd} ${args.join(" ")}`);
    const res = spawnSync(cmd, args, { cwd: root, stdio: "inherit", shell });
    if (res.status !== 0) {
      console.error(
        `"${cmd} ${args.join(" ")}" failed. Fix that and run serenedge self-update again.`,
      );
      process.exit(res.status ?? 1);
    }
  }
  console.log(
    "Updated. Run `serenedge install claude-code` (or another agent name) to refresh it.",
  );
}

const program = new Command();
program.name("serenedge").description("SerenEdge delivery platform CLI").version(cliVersion());

program
  .command("login")
  .description("Authorise this machine via the device flow")
  .option("--url <url>", "Base URL of the SerenEdge app", DEFAULT_URL)
  .action(login);

program.command("logout").description("Remove the stored token").action(logout);
program.command("whoami").description("Show the signed-in user").action(whoami);
program.command("mcp").description("Start the MCP server over stdio").action(mcp);

program
  .command("status")
  .description("Report whether this machine is set up and which project this repo maps to")
  .option("--json", "Machine-readable output")
  .option("--offline", "Skip the server check and trust the stored token")
  .action(statusCmd);

program
  .command("projects")
  .description("List the projects you can work in")
  .option("--json", "Machine-readable output")
  .action(projectsCmd);

const project = program
  .command("project")
  .description("Show the project mapped to this repo")
  .option("--json", "Machine-readable output")
  .action(projectShowCmd);
project
  .command("use")
  .argument("<slug>", "Project slug")
  .description("Map this repo to a project")
  .action(projectUseCmd);

program
  .command("rules")
  .description("Print the project rules: the owner's standing instructions for every agent")
  .option("--hook", "For the session hook: print only what an agent needs, never fail")
  .action(rulesCmd);

const env = program.command("env").description("Environment registry helpers");
env
  .command("check")
  .description("Report which required variables for an environment are missing from this shell")
  .requiredOption("--project <slug>", "Project slug")
  .requiredOption("--env <name>", "Environment name (dev, staging, prod)")
  .option("--url <url>", "Base URL of the SerenEdge app")
  .action(envCheck);
program
  .command("update")
  .argument("<id>", "Update draft id (from the project Updates tab)")
  .description("Fetch a draft client update to rewrite, or post the rewrite back with --set")
  .option("--set <file>", "Post the file's contents as the new body (- for stdin)")
  .option("--url <url>", "Base URL of the SerenEdge app")
  .action(updateCmd);
program
  .command("ci")
  .description("Run this repo's SerenEdge CI on the current commit and upload the report")
  .option("--quick", "Run quickCommand and mark the report quick")
  .option("--dry-run", "Run without uploading")
  .option("--task <key>", "Task key (defaults to the one in the branch name)")
  .option("--at <sha>", "Run at another commit in a temporary worktree (only with --dry-run)")
  .action(async (opts: { quick?: boolean; dryRun?: boolean; task?: string; at?: string }) => {
    process.exit(await runCi({ ...opts, version: cliVersion() }));
  });
program
  .command("self-update")
  .description("Pull the latest CLI source, reinstall and rebuild")
  .action(selfUpdate);
program
  .command("install")
  .argument("<agent>", AGENT_NAMES.join(" | "))
  .description("Install the SerenEdge command pack for a coding agent")
  .action(install);

const repo = program
  .command("repo")
  .description(
    "SerenEdge instructions in this repo's agent files (CLAUDE.md, AGENTS.md, GEMINI.md, Copilot)",
  );
repo
  .command("init")
  .description("Write or refresh the SerenEdge block (Owner)")
  .option("--project <slug>", "Project slug (defaults to this repo's mapping)")
  .option("--dry-run", "Show what would change and write nothing")
  .action(repoInitCmd);
repo
  .command("status")
  .description("Report whether the SerenEdge block is present and current")
  .option("--json", "Machine-readable output")
  .action(repoStatusCmd);

program.parseAsync().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
