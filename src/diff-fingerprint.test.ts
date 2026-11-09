import { describe, expect, it } from "vitest";
import { diffFingerprint, diffFingerprintInput } from "./diff-fingerprint.js";

// The task's change to src/a.ts, as `git diff` prints it.
const change = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1111111..2222222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -10,3 +10,4 @@ export function a() {",
  " const x = 1;",
  "+  await save();",
  "   validate();",
  " return x;",
  "",
].join("\n");

const newFile = [
  "diff --git a/src/b.ts b/src/b.ts",
  "new file mode 100644",
  "index 0000000..5555555",
  "--- /dev/null",
  "+++ b/src/b.ts",
  "@@ -0,0 +1 @@",
  "+export const b = 1;",
  "",
].join("\n");

describe("diffFingerprint", () => {
  it("a moved line changes the fingerprint", () => {
    // The same added line, now after validate(): same +/- lines, other code.
    const moved = change.replace(
      "+  await save();\n   validate();",
      "   validate();\n+  await save();",
    );
    expect(diffFingerprint(moved)).not.toBe(diffFingerprint(change));
  });

  it("an index line or function-context difference does not change it", () => {
    const other = change
      .replace("index 1111111..2222222", "index 33333333333..44444444444")
      .replace("@@ export function a() {", "@@ class A {");
    expect(diffFingerprint(other)).toBe(diffFingerprint(change));
    expect(diffFingerprint(change)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a one-character code change differs", () => {
    expect(diffFingerprint(change)).not.toBe(
      diffFingerprint(change.replace("+  await save();", "+  await save(1);")),
    );
  });

  it("a shifted hunk differs (dev touched the file; the overlap check takes over)", () => {
    expect(diffFingerprint(change.replace("@@ -10,3 +10,4 @@", "@@ -40,3 +40,4 @@"))).not.toBe(
      diffFingerprint(change),
    );
  });

  it("ignores file order and CRLF", () => {
    const a = `${change}${newFile}`;
    const b = `${newFile}${change}`.replace(/\n/g, "\r\n");
    expect(diffFingerprint(a)).toBe(diffFingerprint(b));
  });

  it("names the file a change is in", () => {
    expect(diffFingerprint(change)).not.toBe(
      diffFingerprint(change.replace(/src\/a\.ts/g, "src/c.ts")),
    );
  });

  it("hashes new, deleted, mode and rename lines", () => {
    const emptyNew = [
      "diff --git a/src/e.ts b/src/e.ts",
      "new file mode 100644",
      "index 0000000..e69de29",
      "",
    ].join("\n");
    const emptyDeleted = emptyNew.replace("new file mode", "deleted file mode");
    expect(diffFingerprint(emptyNew)).not.toBe(diffFingerprint(emptyDeleted));

    const mode = (to: string) =>
      ["diff --git a/run.sh b/run.sh", "old mode 100644", `new mode ${to}`, ""].join("\n");
    expect(diffFingerprint(mode("100755"))).not.toBe(diffFingerprint(mode("100644")));

    const rename = (from: string) =>
      [
        `diff --git a/${from} b/src/y.ts`,
        "similarity index 100%",
        `rename from ${from}`,
        "rename to src/y.ts",
        "",
      ].join("\n");
    expect(diffFingerprint(rename("src/x.ts"))).not.toBe(diffFingerprint(rename("src/z.ts")));
    expect(diffFingerprintInput(rename("src/x.ts"))).toBe(
      "src/y.ts\nrename from src/x.ts\nrename to src/y.ts\n\0",
    );
  });

  it("keeps a deleted file under its old path", () => {
    const deleted = [
      "diff --git a/src/old.ts b/src/old.ts",
      "deleted file mode 100644",
      "index 6666666..0000000",
      "--- a/src/old.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-gone",
      "",
    ].join("\n");
    expect(diffFingerprintInput(deleted)).toBe(
      "src/old.ts\ndeleted file mode 100644\n@@ -1 +0,0 @@\n-gone\n\0",
    );
  });

  it("has no fingerprint when a binary file changed", () => {
    const binary = [
      "diff --git a/logo.png b/logo.png",
      "index 7777777..8888888 100644",
      "Binary files a/logo.png and b/logo.png differ",
      "",
    ].join("\n");
    expect(diffFingerprint(`${change}${binary}`)).toBeNull();
    const patch = [
      "diff --git a/logo.png b/logo.png",
      "index 7777777..8888888 100644",
      "GIT binary patch",
      "literal 12",
      "",
    ].join("\n");
    expect(diffFingerprint(patch)).toBeNull();
  });

  it("an empty diff has a fingerprint too", () => {
    expect(diffFingerprint("")).toMatch(/^[0-9a-f]{64}$/);
  });
});
