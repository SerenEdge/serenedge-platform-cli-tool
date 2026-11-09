import { describe, expect, it } from "vitest";
import {
  CLI_VERSION_HEADER,
  cliTooOldMessage,
  compareVersions,
  MIN_CLI_VERSION,
  minCliVersion,
} from "./cli-version.js";

describe("compareVersions", () => {
  it("equal versions compare as 0", () => {
    expect(compareVersions("1.3.0", "1.3.0")).toBe(0);
  });

  it("a lower version compares as -1", () => {
    expect(compareVersions("1.2.0", "1.3.0")).toBe(-1);
    expect(compareVersions("1.3.0", "2.0.0")).toBe(-1);
    expect(compareVersions("1.3.0", "1.3.1")).toBe(-1);
  });

  it("a higher version compares as 1", () => {
    expect(compareVersions("1.3.1", "1.3.0")).toBe(1);
    expect(compareVersions("2.0.0", "1.99.99")).toBe(1);
  });

  it("compares double-digit parts numerically", () => {
    expect(compareVersions("1.10.0", "1.9.0")).toBe(1);
    expect(compareVersions("1.9.0", "1.10.0")).toBe(-1);
  });

  it("treats a missing or unparseable version as 0.0.0", () => {
    expect(compareVersions("", "0.0.0")).toBe(0);
    expect(compareVersions("garbage", "0.0.0")).toBe(0);
    expect(compareVersions("unknown", "1.3.0")).toBe(-1);
    expect(compareVersions("1.x.0", "0.0.0")).toBe(0);
    expect(compareVersions(undefined as unknown as string, "0.0.1")).toBe(-1);
  });

  it("ignores a prerelease or build suffix", () => {
    expect(compareVersions("1.3.0-beta.1", "1.3.0")).toBe(0);
    expect(compareVersions("1.3.0+build.7", "1.3.0")).toBe(0);
    expect(compareVersions("1.2.9-rc.1", "1.3.0")).toBe(-1);
  });

  it("accepts a leading v and surrounding spaces", () => {
    expect(compareVersions(" v1.3.0 ", "1.3.0")).toBe(0);
  });
});

describe("cli version constants", () => {
  it("names the header", () => {
    expect(CLI_VERSION_HEADER).toBe("x-serenedge-cli-version");
  });

  it("the minimum is the first release that sends dodChecks and diffFingerprint", () => {
    expect(MIN_CLI_VERSION).toBe("1.3.0");
  });

  it("the env var MIN_CLI_VERSION overrides the default", () => {
    expect(minCliVersion({})).toBe("1.3.0");
    expect(minCliVersion({ MIN_CLI_VERSION: "0.0.0" })).toBe("0.0.0");
    expect(minCliVersion({ MIN_CLI_VERSION: " 1.4.2 " })).toBe("1.4.2");
  });

  it("an invalid MIN_CLI_VERSION is ignored", () => {
    for (const bad of ["", "1.3", "v1.3.0", "1.3.0-beta", "latest", "1.x.0"]) {
      expect(minCliVersion({ MIN_CLI_VERSION: bad })).toBe("1.3.0");
    }
  });

  it("builds the self-update message", () => {
    expect(cliTooOldMessage("1.2.0", "1.3.0")).toBe(
      "Your serenedge CLI 1.2.0 is older than 1.3.0. Run serenedge self-update and restart the agent session.",
    );
  });
});
