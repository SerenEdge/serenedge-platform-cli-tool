import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_VERSION_HEADER } from "./cli-version.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cliVersion } from "./api.js";
import {
  readConfig,
  recordAuthResult,
  recordMinCliVersion,
  setCurrentProject,
  writeConfig,
} from "./config.js";
import { buildStatus } from "./status.js";

/** A temp repo (with a .git marker) mapped to `slug`. Caller removes it. */
function mappedRepo(slug: string): string {
  const repo = mkdtempSync(join(tmpdir(), "serenedge-status-repo-"));
  mkdirSync(join(repo, ".git"), { recursive: true });
  setCurrentProject(repo, slug);
  return repo;
}

let home: string;
const originalXdg = process.env.XDG_CONFIG_HOME;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "serenedge-status-"));
  process.env.XDG_CONFIG_HOME = home;
});
afterEach(() => {
  if (originalXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = originalXdg;
  rmSync(home, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

describe("buildStatus", () => {
  it("reports not_signed_in with no config and never claims a url", async () => {
    const s = await buildStatus({ cwd: process.cwd(), offline: true });
    expect(s).toMatchObject({ installed: true, signedIn: false, state: "not_signed_in" });
    expect(s.url).toBeNull();
  });

  it("offline mode trusts the token and never makes a request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    writeConfig({ url: "http://x", token: "t", user: { name: "A", email: "a@b.c" } });
    const s = await buildStatus({ cwd: process.cwd(), offline: true });
    expect(s.signedIn).toBe(true);
    expect(s.user).toEqual({ name: "A", email: "a@b.c" });
    expect(s.state).toBe("no_project");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("offline reports ready with a token and a mapped project", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    writeConfig({ url: "http://x", token: "t", user: { name: "A", email: "a@b.c" } });
    const repo = mappedRepo("acme");
    const s = await buildStatus({ cwd: repo, offline: true });
    expect(s).toMatchObject({
      installed: true,
      signedIn: true,
      url: "http://x",
      project: "acme",
      state: "ready",
    });
    expect(s.user).toEqual({ name: "A", email: "a@b.c" });
    expect(fetchMock).not.toHaveBeenCalled();
    rmSync(repo, { recursive: true, force: true });
  });

  it("online reports ready when the server accepts the token", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ user: { name: "A", email: "a@b.c" } }), { status: 200 }),
        ),
    );
    writeConfig({ url: "http://x", token: "t" });
    const repo = mappedRepo("acme");
    const s = await buildStatus({ cwd: repo, offline: false });
    expect(s).toMatchObject({ signedIn: true, project: "acme", state: "ready" });
    expect(s.user).toEqual({ name: "A", email: "a@b.c" });
    rmSync(repo, { recursive: true, force: true });
  });

  it("offline reports token_rejected once a 401 has been recorded", async () => {
    // The session-start hook always passes --offline and makes no request, so
    // a revoked token is only visible here through the recorded flag.
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    writeConfig({ url: "http://x", token: "t", user: { name: "A", email: "a@b.c" } });
    const repo = mappedRepo("acme");
    // What a 401 from an MCP tool or a CLI command leaves behind.
    recordAuthResult(false);

    const s = await buildStatus({ cwd: repo, offline: true });
    expect(s.state).toBe("token_rejected");
    expect(s.signedIn).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    rmSync(repo, { recursive: true, force: true });
  });

  it("online clears a recorded rejection when the token works again", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ user: { name: "A", email: "a@b.c" } }), { status: 200 }),
        ),
    );
    writeConfig({ url: "http://x", token: "t", tokenRejectedAt: "2026-09-06T00:00:00.000Z" });
    const s = await buildStatus({ cwd: process.cwd(), offline: false });
    expect(s.signedIn).toBe(true);
    expect(readConfig()?.tokenRejectedAt).toBeUndefined();
  });

  it("reports token_rejected on a 401", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 401 })));
    writeConfig({ url: "http://x", token: "t" });
    const s = await buildStatus({ cwd: process.cwd(), offline: false });
    expect(s.state).toBe("token_rejected");
    expect(s.signedIn).toBe(false);
    // Recorded, so the next --offline probe (the session hook) knows too.
    expect(readConfig()?.tokenRejectedAt).toBeTruthy();
  });

  it("reports unreachable when the request throws", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));
    writeConfig({ url: "http://x", token: "t" });
    const s = await buildStatus({ cwd: process.cwd(), offline: false });
    expect(s.state).toBe("unreachable");
  });

  it("never includes the token in the payload", async () => {
    writeConfig({ url: "http://x", token: "super-secret-token" });
    const s = await buildStatus({ cwd: process.cwd(), offline: true });
    expect(JSON.stringify(s)).not.toContain("super-secret-token");
  });

  it("reports unknown superpowers when no detector is given", async () => {
    const s = await buildStatus({ cwd: process.cwd(), offline: true });
    expect(s.superpowers).toBe("unknown");
  });

  it("online sends the CLI version and reports both versions (A-298)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          user: { name: "A", email: "a@b.c" },
          cliVersion: cliVersion(),
          minCliVersion: "99.0.0",
          upToDate: false,
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    writeConfig({ url: "http://x", token: "t" });
    const s = await buildStatus({ cwd: process.cwd(), offline: false });
    const init = fetchMock.mock.calls[0]?.[1] as { headers: Record<string, string> };
    expect(init.headers[CLI_VERSION_HEADER]).toBe(cliVersion());
    expect(s).toMatchObject({ cliVersion: cliVersion(), minCliVersion: "99.0.0", upToDate: false });
    // Recorded, so the offline session hook can warn too.
    expect(readConfig()?.minCliVersion).toBe("99.0.0");
  });

  it("offline compares against the last recorded server minimum", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    writeConfig({ url: "http://x", token: "t", minCliVersion: "99.0.0" });
    const old = await buildStatus({ cwd: process.cwd(), offline: true });
    expect(old).toMatchObject({
      cliVersion: cliVersion(),
      minCliVersion: "99.0.0",
      upToDate: false,
    });
    recordMinCliVersion("0.0.1");
    const current = await buildStatus({ cwd: process.cwd(), offline: true });
    expect(current.upToDate).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("offline with nothing recorded does not guess", async () => {
    writeConfig({ url: "http://x", token: "t" });
    const s = await buildStatus({ cwd: process.cwd(), offline: true });
    expect(s).toMatchObject({ cliVersion: cliVersion(), minCliVersion: null, upToDate: null });
  });

  it("recordMinCliVersion keeps the rest of the config", () => {
    writeConfig({ url: "http://x", token: "t", projects: { a: "b" } });
    recordMinCliVersion("1.4.0");
    expect(readConfig()).toMatchObject({
      url: "http://x",
      projects: { a: "b" },
      minCliVersion: "1.4.0",
    });
  });

  it("reports what the injected detector says", async () => {
    writeConfig({ url: "http://x", token: "t", user: { name: "A", email: "a@b.c" } });
    const s = await buildStatus({
      cwd: process.cwd(),
      offline: true,
      superpowers: () => "missing",
    });
    expect(s.superpowers).toBe("missing");
  });
});
