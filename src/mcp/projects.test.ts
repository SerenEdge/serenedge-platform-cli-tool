import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer, CLI_VERSION_HEADER, type ContextResolver, NOT_SIGNED_IN } from "./index.js";

function text(res: unknown): string {
  const content = (res as { content?: { text: string }[] }).content ?? [];
  return content[0]?.text ?? "";
}

async function connect(resolve: ContextResolver, writeProject = vi.fn(), onAuthResult = vi.fn()) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const onMinCliVersion = vi.fn();
  const server = buildServer(resolve, writeProject, onAuthResult, {
    version: "1.3.0",
    onMinCliVersion,
  });
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, writeProject, onAuthResult, onMinCliVersion };
}

const SIGNED_OUT: ContextResolver = () => ({ error: "Not signed in to SerenEdge." });
const withProject =
  (project: string | null): ContextResolver =>
  () => ({
    url: "http://api.test",
    token: "tok-123",
    project,
    user: "Tester",
  });

describe("mcp server context resolution", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns an actionable error from every tool when not signed in", async () => {
    const { client } = await connect(SIGNED_OUT);
    // Each tool gets arguments its own schema accepts. Sharing one argument
    // object across tools would let a zod rejection masquerade as the
    // not-signed-in error this test is actually asserting.
    const cases: [string, Record<string, unknown>][] = [
      ["list_my_tasks", {}],
      ["get_task", { key: "X-1" }],
      ["ask_kb", { question: "where is auth?" }],
      ["get_project_summary", {}],
      ["list_my_projects", {}],
      ["switch_project", { slug: "acme" }],
    ];
    for (const [name, args] of cases) {
      const res = await client.callTool({ name, arguments: args });
      expect(res.isError, `${name} should error`).toBe(true);
      expect(text(res), `${name} message`).toContain("Not signed in");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("defaults a project-scoped tool to the current project", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const { client } = await connect(withProject("acme"));
    await client.callTool({ name: "get_project_summary", arguments: {} });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://api.test/api/agent/projects/acme/summary",
      expect.anything(),
    );
  });

  it("lets an explicit project argument win over the current project", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const { client } = await connect(withProject("acme"));
    await client.callTool({ name: "get_project_summary", arguments: { project: "other" } });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://api.test/api/agent/projects/other/summary",
      expect.anything(),
    );
  });

  it("explains how to map the repo when no project is available", async () => {
    const { client } = await connect(withProject(null));
    const res = await client.callTool({ name: "get_project_summary", arguments: {} });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("not mapped to a SerenEdge project");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("marks the current project in list_my_projects", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          projects: [
            { slug: "acme", name: "Acme", status: "active", roles: [], open_tasks: 2 },
            { slug: "other", name: "Other", status: "active", roles: [], open_tasks: 0 },
          ],
        }),
        { status: 200 },
      ),
    );
    const { client } = await connect(withProject("acme"));
    const res = await client.callTool({ name: "list_my_projects", arguments: {} });
    const payload = JSON.parse(text(res)) as {
      current: string | null;
      projects: { slug: string; current: boolean }[];
    };
    expect(payload.current).toBe("acme");
    expect(payload.projects.find((p) => p.slug === "acme")?.current).toBe(true);
    expect(payload.projects.find((p) => p.slug === "other")?.current).toBe(false);
  });

  it("list_my_projects does not show a completed mapped project as current", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          projects: [{ slug: "other", name: "Other", status: "active", roles: [], open_tasks: 0 }],
        }),
        { status: 200 },
      ),
    );
    const { client } = await connect(withProject("done-project"));
    const res = await client.callTool({ name: "list_my_projects", arguments: {} });
    const payload = JSON.parse(text(res)) as { current: string | null; note?: string };
    expect(payload.current).toBeNull();
    expect(payload.note).toContain("done-project");
  });

  it("switch_project writes a valid slug", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ projects: [{ slug: "acme", name: "Acme", status: "active" }] }),
        { status: 200 },
      ),
    );
    const { client, writeProject } = await connect(withProject(null));
    const res = await client.callTool({ name: "switch_project", arguments: { slug: "acme" } });
    expect(res.isError).toBeFalsy();
    expect(writeProject).toHaveBeenCalledWith("acme");
  });

  it("switch_project rejects a slug the user is not a member of", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ projects: [{ slug: "acme", name: "Acme", status: "active" }] }),
        { status: 200 },
      ),
    );
    const { client, writeProject } = await connect(withProject(null));
    const res = await client.callTool({ name: "switch_project", arguments: { slug: "nope" } });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("acme");
    expect(writeProject).not.toHaveBeenCalled();
  });

  it("turns a rejected token into the same actionable message as no token", async () => {
    // The API answers a stale or revoked token with a bare
    // {"error":"unauthorized"}, which tells the agent nothing it can act on.
    // A fresh Response per call: a body can only be read once.
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
    );
    const { client } = await connect(withProject("acme"));
    for (const [name, args] of [
      ["list_my_tasks", {}],
      ["get_task", { key: "X-1" }],
      ["list_my_projects", {}],
    ] as [string, Record<string, unknown>][]) {
      const res = await client.callTool({ name, arguments: args });
      expect(res.isError, `${name} should error`).toBe(true);
      expect(text(res), `${name} message`).toBe(NOT_SIGNED_IN);
      expect(text(res)).not.toContain("unauthorized");
    }
  });

  it("reports a 401 back to the CLI so `status --offline` can see it", async () => {
    // The session hook is local-only, so a revoked token is invisible to it
    // unless something that did talk to the server recorded the rejection.
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
      }),
    );
    const { client, onAuthResult } = await connect(withProject("acme"));
    await client.callTool({ name: "list_my_tasks", arguments: {} });
    expect(onAuthResult).toHaveBeenCalledWith(false);
    expect(onAuthResult).not.toHaveBeenCalledWith(true);
  });

  it("reports a success back to the CLI so a stale rejection is cleared", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ tasks: [] }), { status: 200 }));
    const { client, onAuthResult } = await connect(withProject("acme"));
    await client.callTool({ name: "list_my_tasks", arguments: {} });
    expect(onAuthResult).toHaveBeenCalledWith(true);
  });

  it("leaves the recorded state alone for a failure that is not a 401", async () => {
    // A 500 says nothing about the token; clearing or setting the flag here
    // would either hide a real rejection or invent one.
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "boom" }), { status: 500 }));
    const { client, onAuthResult } = await connect(withProject("acme"));
    await client.callTool({ name: "list_my_tasks", arguments: {} });
    expect(onAuthResult).not.toHaveBeenCalled();
  });

  it("reports the outcome of the projects fetch too", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
      }),
    );
    const { client, onAuthResult } = await connect(withProject(null));
    await client.callTool({ name: "list_my_projects", arguments: {} });
    expect(onAuthResult).toHaveBeenCalledWith(false);
  });

  it("serenedge_status reports the resolved context without the token", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ user: null, cliVersion: "1.3.0", minCliVersion: "1.3.0", upToDate: true }),
        { status: 200 },
      ),
    );
    const { client } = await connect(withProject("acme"));
    const res = await client.callTool({ name: "serenedge_status", arguments: {} });
    const body = text(res);
    expect(body).not.toContain("tok-123");
    expect(JSON.parse(body)).toMatchObject({ signedIn: true, project: "acme", user: "Tester" });
  });

  it("sends the CLI version header on every call (A-298)", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ tasks: [] }), { status: 200 }));
    const { client } = await connect(withProject("acme"));
    await client.callTool({ name: "list_my_tasks", arguments: {} });
    const init = fetchMock.mock.calls[0]?.[1] as { headers: Record<string, string> };
    expect(init.headers[CLI_VERSION_HEADER]).toBe("1.3.0");
    expect(CLI_VERSION_HEADER).toBe("x-serenedge-cli-version");
  });

  it("reports the real version in the MCP handshake", async () => {
    const { client } = await connect(withProject("acme"));
    expect(client.getServerVersion()).toMatchObject({ name: "serenedge", version: "1.3.0" });
  });

  it("serenedge_status shows both versions and the update instruction when out of date", async () => {
    const message =
      "Your serenedge CLI 1.2.0 is older than 1.4.0. Run serenedge self-update and restart the agent session.";
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          user: null,
          cliVersion: "1.3.0",
          minCliVersion: "1.4.0",
          upToDate: false,
          updateMessage: message,
        }),
        { status: 200 },
      ),
    );
    const { client, onMinCliVersion } = await connect(withProject("acme"));
    const res = await client.callTool({ name: "serenedge_status", arguments: {} });
    expect(fetchMock).toHaveBeenCalledWith("http://api.test/api/agent/me", expect.anything());
    expect(JSON.parse(text(res))).toMatchObject({
      signedIn: true,
      cliVersion: "1.3.0",
      minCliVersion: "1.4.0",
      upToDate: false,
      update: message,
    });
    // Recorded so the local-only session hook can warn next time.
    expect(onMinCliVersion).toHaveBeenCalledWith("1.4.0");
  });

  it("serenedge_status still answers when the server cannot be reached", async () => {
    fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));
    const { client } = await connect(withProject("acme"));
    const res = await client.callTool({ name: "serenedge_status", arguments: {} });
    const body = JSON.parse(text(res)) as Record<string, unknown>;
    expect(body).toMatchObject({ signedIn: true, cliVersion: "1.3.0", upToDate: null });
    expect(String(body.versionCheck)).toContain("Could not reach");
  });

  it("passes a 426 refusal through and records the server minimum", async () => {
    const message =
      "Your serenedge CLI 1.3.0 is older than 1.4.0. Run serenedge self-update and restart the agent session.";
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: message, minVersion: "1.4.0", yourVersion: "1.3.0" }), {
        status: 426,
      }),
    );
    const { client, onAuthResult, onMinCliVersion } = await connect(withProject("acme"));
    const res = await client.callTool({ name: "list_my_tasks", arguments: {} });
    expect(res.isError).toBe(true);
    expect(text(res)).toBe(message);
    expect(onMinCliVersion).toHaveBeenCalledWith("1.4.0");
    expect(onAuthResult).not.toHaveBeenCalled();
  });
});
