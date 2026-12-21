// Local copy of packages/shared/src/cli-version.ts in the platform repo (this repo
// has no @serenedge/shared). Keep the two in step.

// CLI and server version handshake (A-298). Pure and Edge-safe: no Node
// modules, so it can live in the shared barrel.

/**
 * The oldest serenedge CLI (and the MCP server bundled with it) the agent API
 * accepts. 1.3.0 was the first release that sends both `dodChecks` on
 * submit_for_review and `diffFingerprint` on CI reports (SLURM-1). 1.4.0
 * (A-335) ships the v2 Claude Code plugin: `plan`, `run` and `kb` with the
 * builder and reviewer agents, in place of the v1 commands that drive tools
 * and flows v2 removes. Raise this whenever the server starts requiring
 * something only a newer CLI sends.
 */
export const MIN_CLI_VERSION = "1.4.0";

/** Strict major.minor.patch, the only form the env override accepts. */
const SEMVER = /^\d+\.\d+\.\d+$/;

/**
 * The minimum the gate enforces right now: the `MIN_CLI_VERSION` env var when
 * it is a plain major.minor.patch, else the compiled-in default. Read on every
 * call, so the Owner can lower it in Coolify (for example to 0.0.0 while a CLI
 * release is not yet public) without a new build. An invalid value is ignored.
 */
export function minCliVersion(
  env: Record<string, string | undefined> | undefined = typeof process === "undefined"
    ? undefined
    : process.env,
): string {
  const raw = env?.MIN_CLI_VERSION?.trim();
  return raw && SEMVER.test(raw) ? raw : MIN_CLI_VERSION;
}

/** Request header carrying the client's version, on every CLI and MCP call. */
export const CLI_VERSION_HEADER = "x-serenedge-cli-version";

function parts(version: string): [number, number, number] {
  if (typeof version !== "string") return [0, 0, 0];
  // Drop a prerelease or build suffix: 1.3.0-beta.1 and 1.3.0+7 count as 1.3.0.
  const core = version.trim().replace(/^v/i, "").split(/[-+]/)[0] ?? "";
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(core);
  if (!match) return [0, 0, 0];
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * Compares numeric major.minor.patch. A missing or unparseable version
 * compares as 0.0.0, so it is below every real minimum.
 */
export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const left = parts(a);
  const right = parts(b);
  for (let i = 0; i < 3; i += 1) {
    const l = left[i] ?? 0;
    const r = right[i] ?? 0;
    if (l < r) return -1;
    if (l > r) return 1;
  }
  return 0;
}

/** The refusal text for a CLI below the minimum. */
export function cliTooOldMessage(have: string, min: string): string {
  return `Your serenedge CLI ${have} is older than ${min}. Run serenedge self-update and restart the agent session.`;
}
