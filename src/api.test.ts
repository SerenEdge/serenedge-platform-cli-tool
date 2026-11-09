import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLI_VERSION_HEADER as MCP_HEADER } from "./mcp/index.js";
import { CLI_VERSION_HEADER, compareVersions, MIN_CLI_VERSION } from "./cli-version.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agentFetch, cliVersion } from "./api.js";

const pkg = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8"),
) as { version: string };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("cli version (A-298)", () => {
  it("is read from package.json", () => {
    expect(cliVersion()).toBe(pkg.version);
  });

  it("this workspace's CLI is not below the server minimum", () => {
    // A CLI built from this repo must be accepted by a server built from it.
    expect(compareVersions(cliVersion(), MIN_CLI_VERSION)).toBeGreaterThanOrEqual(0);
  });

  it("the MCP server sends the same header the server reads", () => {
    expect(MCP_HEADER).toBe(CLI_VERSION_HEADER);
  });

  it("agentFetch adds the version header and keeps the caller's headers", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await agentFetch("http://x/api/agent/projects", {
      method: "POST",
      headers: { authorization: "Bearer t" },
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://x/api/agent/projects");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      authorization: "Bearer t",
      [CLI_VERSION_HEADER]: pkg.version,
    });
  });
});
