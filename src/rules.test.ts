import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearConfig,
  normalizeRepoKey,
  readConfig,
  recordAuthResult,
  rulesDir,
  writeConfig,
} from "./config.js";
import { hookText, loadRules, rulesText } from "./rules.js";

// A-356: `serenedge rules` and the SessionStart hook that prints it. Every
// path here is a temporary one: no real config, home or server is touched.

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOKS = resolve(HERE, "../plugins/claude-code/hooks");
const TEXT = '<project-rules project="acme" version="2">\n- Never use Redux.\n</project-rules>';

let root: string;
let repo: string;
let server: Server | null = null;
let seen: { url: string; auth: string | undefined }[] = [];
let answer: (res: ServerResponse) => void;
const children: ChildProcess[] = [];

const json = (status: number, body: unknown) => (res: ServerResponse) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
const rules = (text: string | null) => json(200, { project: "acme", version: 2, text });

async function listen(): Promise<string> {
  const made = createServer((req, res) => {
    seen.push({ url: req.url ?? "", auth: req.headers.authorization });
    answer(res);
  });
  server = made;
  await new Promise<void>((done) => made.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(made.address() as AddressInfo).port}`;
}

async function stop(): Promise<void> {
  const s = server;
  server = null;
  if (!s) return;
  s.closeAllConnections();
  await new Promise((done) => s.close(done));
}

function signIn(url: string, mapped = true): void {
  writeConfig({
    url,
    token: "stub-device-token",
    ...(mapped ? { projects: { [normalizeRepoKey(repo)]: "acme" } } : {}),
  });
}

const savedFiles = () => (existsSync(rulesDir()) ? readdirSync(rulesDir()) : []);
const load = (timeoutMs = 2000) => loadRules({ cwd: join(repo, "src"), timeoutMs });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "serenedge-rules-"));
  repo = join(root, "repo");
  mkdirSync(join(repo, "src"), { recursive: true });
  vi.stubEnv("XDG_CONFIG_HOME", join(root, "config"));
  seen = [];
  answer = rules(TEXT);
});

afterEach(async () => {
  for (const c of children.splice(0)) c.kill();
  await stop();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("loadRules", () => {
  it("asks for the mapped project with the stored token and keeps a private copy", async () => {
    signIn(await listen());
    expect(await load()).toEqual({ state: "fresh", text: TEXT });
    expect(seen).toEqual([
      { url: "/api/agent/kb/rules?project=acme", auth: "Bearer stub-device-token" },
    ]);
    const [file] = savedFiles();
    const path = join(rulesDir(), file ?? "");
    expect(path.startsWith(root)).toBe(true);
    expect(readFileSync(path, "utf8")).not.toContain("stub-device-token");
    if (process.platform !== "win32") {
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(rulesDir()).mode & 0o777).toBe(0o700);
    }
    expect(existsSync(join(repo, ".serenedge"))).toBe(false);
  });

  it("does nothing, and calls nobody, when not signed in or not mapped", async () => {
    expect(hookText(await load())).toBe("");
    signIn(await listen(), false);
    expect(await load()).toEqual({ state: "unmapped" });
    expect(hookText({ state: "unmapped" })).toBe("");
    expect(seen).toEqual([]);
  });

  it("offline with a saved copy: gives it, clearly dated", async () => {
    signIn(await listen());
    await load();
    await stop();
    const r = await load();
    expect(r).toMatchObject({ state: "saved", text: TEXT });
    const text = hookText(r);
    expect(text).toMatch(
      /could not be reached\. These are the project rules saved on \d{4}-\d\d-\d\d \d\d:\d\d UTC; they may be out of date/,
    );
    expect(text.endsWith(TEXT)).toBe(true);
  });

  it("offline without a saved copy: says so instead of staying silent", async () => {
    signIn(await listen());
    await stop();
    expect(await load()).toEqual({ state: "unavailable" });
    expect(hookText({ state: "unavailable" })).toMatch(/no saved copy.*get_project_rules/);
  });

  it("a server that hangs, or answers half, does not hold the session", async () => {
    signIn(await listen());
    await load();
    for (const slow of [
      () => {},
      (res: ServerResponse) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.write('{"text":');
      },
    ]) {
      answer = slow;
      const started = Date.now();
      expect((await load(300)).state).toBe("saved");
      expect(Date.now() - started).toBeLessThan(3000);
    }
  });

  it.each([401, 403, 404])("a refusal (%i) drops the copy and prints nothing", async (status) => {
    signIn(await listen());
    await load();
    expect(savedFiles()).toHaveLength(1);
    answer = json(status, { error: "no access" });
    const r = await load();
    expect(r.state).toBe("no_access");
    expect(hookText(r)).toBe("");
    expect(savedFiles()).toHaveLength(0);
    await stop();
    expect((await load()).state).toBe("unavailable");
  });

  it("a server error, a rate limit or a proxy's own 404 keeps the copy", async () => {
    signIn(await listen());
    await load();
    for (const a of [
      json(500, { error: "x" }),
      json(429, { error: "rate limited" }),
      json(426, { error: "too old", minVersion: "9.0.0" }),
      (res: ServerResponse) => {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("404 page not found");
      },
    ]) {
      answer = a;
      expect((await load()).state).toBe("saved");
    }
  });

  it("no rules any more drops the copy, and only a person is told", async () => {
    signIn(await listen());
    await load();
    answer = rules(null);
    const r = await load();
    expect(r).toEqual({ state: "none" });
    expect(hookText(r)).toBe("");
    expect(rulesText(r)).toMatch(/no project rules yet/);
    expect(savedFiles()).toHaveLength(0);
  });

  it("a copy of another server or project, or a broken one, is not used", async () => {
    signIn(await listen());
    await load();
    await stop();
    const path = join(rulesDir(), savedFiles()[0] ?? "");
    const saved = JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
    for (const bad of [
      { ...saved, project: "other" },
      { ...saved, url: "http://other" },
      { ...saved, savedAt: "soon" },
      "x",
    ]) {
      writeFileSync(path, JSON.stringify(bad));
      expect((await load()).state).toBe("unavailable");
    }
  });

  it("signing out, or a rejected token on any call, removes every copy", async () => {
    signIn(await listen());
    await load();
    recordAuthResult(false);
    expect(savedFiles()).toHaveLength(0);
    expect(readConfig()?.tokenRejectedAt).toBeTruthy();
    await load();
    expect(savedFiles()).toHaveLength(1);
    clearConfig();
    expect(savedFiles()).toHaveLength(0);
  });
});

const hasBash = spawnSync("bash", ["-c", "exit 0"]).status === 0;

/** Runs the shipped hook with a `serenedge` on PATH that runs this CLI's build (run `pnpm build` first). */
function runHook(): Promise<{ status: number | null; stdout: string; ms: number }> {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const entry = resolve(HERE, "../dist/index.js").replace(/\\/g, "/");
  writeFileSync(
    join(bin, "serenedge"),
    `#!/usr/bin/env bash\nexec node '${entry}' "$@"\n`,
    { mode: 0o755 },
  );
  const started = Date.now();
  const child = spawn("bash", [join(HOOKS, "project-rules.sh")], {
    cwd: repo,
    env: {
      ...process.env,
      XDG_CONFIG_HOME: join(root, "config"),
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  children.push(child);
  child.stdin?.end(JSON.stringify({ hook_event_name: "SessionStart", source: "compact" }));
  let stdout = "";
  child.stdout?.on("data", (d) => {
    stdout += String(d);
  });
  return new Promise((done) => {
    child.on("close", (status) => done({ status, stdout, ms: Date.now() - started }));
  });
}

describe.skipIf(!hasBash)("project-rules.sh with the real CLI (skipped: no bash)", () => {
  it("prints the rules, the saved copy, or nothing, and always exits 0", async () => {
    signIn(await listen());
    expect(await runHook()).toMatchObject({ status: 0, stdout: `${TEXT}\n` });

    answer = () => {};
    const slow = await runHook();
    expect(slow.status).toBe(0);
    expect(slow.stdout).toContain("could not be reached");
    expect(slow.stdout).toContain("- Never use Redux.");

    answer = json(403, { error: "You cannot read this project's knowledge base" });
    expect(await runHook()).toMatchObject({ status: 0, stdout: "" });

    signIn("http://127.0.0.1:9", false);
    expect(await runHook()).toMatchObject({ status: 0, stdout: "" });
  }, 120_000);

  it("prints nothing with an old CLI that has no such command, or with none", () => {
    const bin = join(root, "old");
    mkdirSync(bin);
    writeFileSync(join(bin, "serenedge"), "#!/usr/bin/env bash\necho partial\nexit 1\n", {
      mode: 0o755,
    });
    for (const PATH of [`${bin}${delimiter}${process.env.PATH ?? ""}`]) {
      const r = spawnSync("bash", [join(HOOKS, "project-rules.sh")], {
        encoding: "utf8",
        env: { ...process.env, PATH },
      });
      expect([r.status, r.stdout]).toEqual([0, ""]);
    }
  });

  it("is wired to every way a session starts, with a short timeout", () => {
    const hooks = JSON.parse(readFileSync(join(HOOKS, "hooks.json"), "utf8")) as {
      hooks: { SessionStart: { matcher: string; hooks: { command: string; timeout: number }[] }[] };
    };
    const [start] = hooks.hooks.SessionStart;
    expect(start?.matcher.split("|").sort()).toEqual([
      "clear",
      "compact",
      "fork",
      "resume",
      "startup",
    ]);
    const rulesHook = start?.hooks.find((h) => h.command.includes("project-rules.sh"));
    expect(rulesHook?.timeout).toBeLessThan(10);
  });
});
