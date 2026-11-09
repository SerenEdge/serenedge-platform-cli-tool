import { compareVersions } from "./cli-version.js";
import { agentFetch, cliVersion } from "./api.js";
import {
  currentProject,
  normalizeRepoKey,
  readConfig,
  recordAuthResult,
  recordMinCliVersion,
} from "./config.js";
import type { SuperpowersState } from "./superpowers.js";

export type StatusState =
  | "not_signed_in"
  | "unreachable"
  | "token_rejected"
  | "no_project"
  | "ready";

export type StatusPayload = {
  /** Always true: if the CLI were missing, nothing would print this at all. */
  installed: true;
  signedIn: boolean;
  url: string | null;
  user: { name: string | null; email: string } | null;
  repo: string | null;
  project: string | null;
  state: StatusState;
  /** "unknown" unless a detector ran: the offline session hook never spawns claude. */
  superpowers: SuperpowersState;
  /** This CLI's version (A-298). */
  cliVersion: string;
  /** The server's minimum, from this call or the last one that reported it; null if never seen. */
  minCliVersion: string | null;
  /** False when this CLI is below the minimum; null when the minimum is unknown. */
  upToDate: boolean | null;
};

function versionFields(version: string, min: string | null) {
  return {
    cliVersion: version,
    minCliVersion: min,
    upToDate: min ? compareVersions(version, min) >= 0 : null,
  };
}

/**
 * The single state probe the session hook calls. Never prints or returns the
 * token. `offline` skips the /api/agent/me round trip so session start stays
 * local-only and cannot hang on a dead network.
 */
export async function buildStatus(opts: {
  cwd: string;
  offline: boolean;
  superpowers?: () => SuperpowersState;
}): Promise<StatusPayload> {
  const superpowers = opts.superpowers ? opts.superpowers() : "unknown";
  const version = cliVersion();
  const config = readConfig();
  const repo = normalizeRepoKey(opts.cwd);
  const project = currentProject(opts.cwd);

  if (!config) {
    return {
      installed: true,
      signedIn: false,
      url: null,
      user: null,
      repo,
      project: null,
      state: "not_signed_in",
      superpowers,
      ...versionFields(version, null),
    };
  }

  const base = {
    installed: true as const,
    url: config.url,
    repo,
    project,
    superpowers,
    ...versionFields(version, config.minCliVersion ?? null),
  };

  if (opts.offline) {
    // A token the server has already rejected outranks the ready/no_project
    // decision. Session start stays local-only, so the last recorded 401 from
    // an MCP tool or a CLI command is the only evidence available here.
    if (config.tokenRejectedAt) {
      return { ...base, signedIn: false, user: null, state: "token_rejected" };
    }
    return {
      ...base,
      signedIn: true,
      user: config.user ?? null,
      state: project ? "ready" : "no_project",
    };
  }

  let res: Response;
  try {
    // `/api/agent/me` answers any CLI version, so an old CLI still gets here.
    res = await agentFetch(`${config.url.replace(/\/$/, "")}/api/agent/me`, {
      headers: { authorization: `Bearer ${config.token}` },
    });
  } catch {
    return { ...base, signedIn: false, user: config.user ?? null, state: "unreachable" };
  }
  if (res.status === 401) {
    recordAuthResult(false);
    return { ...base, signedIn: false, user: null, state: "token_rejected" };
  }
  if (!res.ok) {
    return { ...base, signedIn: false, user: config.user ?? null, state: "unreachable" };
  }
  recordAuthResult(true);
  const { user, minCliVersion } = (await res.json().catch(() => ({ user: null }))) as {
    user: { name: string | null; email: string } | null;
    minCliVersion?: unknown;
  };
  const min = typeof minCliVersion === "string" ? minCliVersion : (config.minCliVersion ?? null);
  if (typeof minCliVersion === "string") recordMinCliVersion(minCliVersion);
  return {
    ...base,
    ...versionFields(version, min),
    signedIn: true,
    user,
    state: project ? "ready" : "no_project",
  };
}
