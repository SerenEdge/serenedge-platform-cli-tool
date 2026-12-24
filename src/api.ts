import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLI_VERSION_HEADER } from "./cli-version.js";
import { recordMinCliVersion } from "./config.js";

/** `dist/index.js` when bundled, `src/*.ts` from source: both sit one
 * directory below the package root, so the same relative walk works for each. */
export const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Read from package.json at runtime rather than hardcoded: the published
 * package and this repo's workspace copy carry different version numbers, and
 * `serenedge --version` is how a user tells the two builds apart. It is also
 * the version the agent API checks (A-298), for the CLI and the bundled MCP
 * server alike. "unknown" compares as 0.0.0 there, so it is refused.
 */
export function cliVersion(): string {
  try {
    const raw = readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8");
    return (JSON.parse(raw) as { version?: string }).version ?? "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * The one way this CLI calls the SerenEdge server: `fetch` plus the
 * `X-Serenedge-Cli-Version` header. A 426 (this CLI is below the server's
 * minimum) carries the self-update message in `error`, which every caller
 * already prints; the minimum is recorded here so `status --offline` and the
 * session hook can warn before the next refusal.
 */
export async function agentFetch(
  url: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  } = {},
): Promise<Response> {
  const res = await fetch(url, {
    ...init,
    headers: { ...(init.headers ?? {}), [CLI_VERSION_HEADER]: cliVersion() },
  });
  if (res.status === 426) {
    const body = (await res
      .clone()
      .json()
      .catch(() => null)) as { minVersion?: unknown } | null;
    if (typeof body?.minVersion === "string") recordMinCliVersion(body.minVersion);
  }
  return res;
}
