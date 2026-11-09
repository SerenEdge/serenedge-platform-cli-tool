// Local copy of packages/shared/src/diff-fingerprint.ts in the platform repo (this repo
// has no @serenedge/shared). Keep the two in step.

import { createHash } from "node:crypto";

// The fingerprint of a task's own changes (A-290). A passed full local CI
// report still counts after a rebase when the fingerprint is unchanged and
// dev's changes do not overlap the task's files (build plan 0.12 item 3).
//
// Computed by `serenedge ci` from `git diff <merge-base>...HEAD` and by the
// server from the GitHub pull request diff, so it keeps only what both print
// the same way: each file's path, its mode, new, deleted and rename lines,
// and every hunk with its line ranges and context lines. Only the `index`
// line (whose abbreviation length differs), similarity scores and the
// function-context text after a hunk header are dropped. When dev did not
// touch the task's files a rebase leaves all of that unchanged; when it did,
// the overlap check asks for the quick run anyway. A moved line therefore
// changes the fingerprint, as it should.
//
// Binary changes cannot be compared from a text diff, so a diff with one has
// no fingerprint (null): the report then has to be for the head.
//
// Not re-exported from the shared barrel: it imports `node:crypto`, and the
// barrel is loaded by Edge middleware. Import `@serenedge/shared/diff-fingerprint`.

function unquote(p: string): string {
  if (!p.startsWith('"') || !p.endsWith('"') || p.length < 2) return p;
  // git C-quotes paths with unusual characters; octal escapes are UTF-8 bytes.
  const body = p.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < body.length; i++) {
    const ch = body[i] as string;
    if (ch !== "\\") {
      for (const b of Buffer.from(ch, "utf8")) bytes.push(b);
      continue;
    }
    const next = body[i + 1] ?? "";
    if (/[0-7]/.test(next)) {
      bytes.push(Number.parseInt(body.slice(i + 1, i + 4), 8));
      i += 3;
      continue;
    }
    const map: Record<string, string> = { n: "\n", t: "\t", '"': '"', "\\": "\\" };
    for (const b of Buffer.from(map[next] ?? next, "utf8")) bytes.push(b);
    i += 1;
  }
  return Buffer.from(bytes).toString("utf8");
}

/** The path in a `--- a/x` or `+++ b/x` line, or null for /dev/null. */
function markerPath(rest: string): string | null {
  const p = unquote(rest.replace(/\t$/, ""));
  if (p === "/dev/null") return null;
  return p.replace(/^[ab]\//, "");
}

/** The new path in a `diff --git a/x b/y` header. */
function headerPath(rest: string): string {
  const quoted = /"((?:[^"\\]|\\.)*)"$/.exec(rest);
  if (quoted) return unquote(`"${quoted[1]}"`).replace(/^b\//, "");
  const at = rest.lastIndexOf(" b/");
  return at >= 0 ? rest.slice(at + 3) : rest;
}

/** Extended header lines hashed as they are; GitHub prints them as git does. */
const KEPT_HEADERS = [
  "new file mode ",
  "deleted file mode ",
  "old mode ",
  "new mode ",
  "rename from ",
  "rename to ",
];

const HUNK_HEADER = /^(@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@)/;

/**
 * The normalised text the fingerprint hashes: one block per file, sorted by
 * path. Null when the diff has a binary change.
 */
export function diffFingerprintInput(unifiedDiff: string): string | null {
  const files: { path: string; lines: string[] }[] = [];
  let current: { path: string; lines: string[] } | null = null;
  let inHunk = false;
  for (const raw of unifiedDiff.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.startsWith("diff --git ")) {
      current = { path: headerPath(line.slice("diff --git ".length)), lines: [] };
      files.push(current);
      inHunk = false;
      continue;
    }
    if (!current) continue;
    const hunk = HUNK_HEADER.exec(line);
    if (hunk) {
      // The ranges stay; the function-context text after them is dropped.
      inHunk = true;
      current.lines.push(hunk[1] as string);
      continue;
    }
    if (inHunk) {
      // Added, removed and context lines, and `\ No newline at end of file`.
      if (/^[-+ \\]/.test(line)) current.lines.push(line);
      continue;
    }
    // The extended header before the first hunk.
    if (line.startsWith("Binary files ") || line === "GIT binary patch") return null;
    if (line.startsWith("--- ") || line.startsWith("+++ ")) {
      const p = markerPath(line.slice(4));
      if (p !== null) current.path = p;
      continue;
    }
    if (KEPT_HEADERS.some((h) => line.startsWith(h))) current.lines.push(line);
    if (line.startsWith("rename to ")) {
      current.path = unquote(line.slice("rename to ".length));
    }
  }
  return files
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((f) => `${f.path}\n${f.lines.map((l) => `${l}\n`).join("")}\0`)
    .join("");
}

/** SHA-256 hex of `diffFingerprintInput`: the report's `diffFingerprint`. Null for a binary change. */
export function diffFingerprint(unifiedDiff: string): string | null {
  const input = diffFingerprintInput(unifiedDiff);
  return input === null ? null : createHash("sha256").update(input, "utf8").digest("hex");
}
