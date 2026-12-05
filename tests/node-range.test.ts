import { describe, expect, it } from "vitest";
import { parseNodeRange, parseNodeVersionFile, rangeAllows, type NodeVersion } from "../src/utils/nodeRange.js";

function allows(range: string, version: string): boolean {
  const parsed = parseNodeRange(range);
  if (!parsed) throw new Error(`invalid range ${range}`);
  return rangeAllows(parsed, version.split(".").map(Number) as NodeVersion);
}

describe("parseNodeRange", () => {
  // Valid / invalid exactly as npm's semver.validRange decides (checked against semver 7).
  it.each([">=22.12", ">= 22", "v22", "22.x", "^22 || ^24", ">=22 <25", "", "*", "x", ">22", "22 - 24", "22.12 - 24", ">=22.12.0-0", "~22", "~> 22.1", "=22.12.0", "22.12.0+build", "16.x || >=18", ">=22 <= 24"])(
    "accepts %j",
    (range) => {
      expect(parseNodeRange(range)).toBeDefined();
    },
  );

  it.each(["22+", ">=22.12,<25", "node >= 22", "latest", "lts", "lts/*", "22.012", ">=22 - 24", "^22 | ^24"])(
    "rejects %j, which npm cannot read",
    (range) => {
      expect(parseNodeRange(range)).toBeUndefined();
    },
  );
});

describe("rangeAllows (matches semver.satisfies)", () => {
  it.each([
    [">=22.12", "22.12.0", true],
    [">=22.12", "22.11.9", false],
    [">=22.12", "24.0.0", true],
    ["^22.12.0 || ^24.0.0", "23.0.0", false],
    ["^22.12.0 || ^24.0.0", "24.4.1", true],
    [">=22 <25", "25.0.0", false],
    [">22", "22.99.0", false],
    [">22", "23.0.0", true],
    [">22.12", "22.12.4", false],
    [">22.12", "22.13.0", true],
    ["<=22", "22.99.0", true],
    ["<=22", "23.0.0", false],
    ["~22.12.3", "22.12.2", false],
    ["~22.12.3", "22.13.0", false],
    ["~22.12.3", "22.12.9", true],
    ["22 - 24", "24.9.9", true],
    ["22 - 24", "25.0.0", false],
    ["22.12 - 24.1", "24.2.0", false],
    ["^0.10", "0.10.5", true],
    ["^0.10", "0.11.0", false],
    ["=22.12.0", "22.12.1", false],
    ["*", "16.0.0", true],
    [">*", "22.0.0", false],
  ])("%j allows %s: %s", (range, version, expected) => {
    expect(allows(range, version)).toBe(expected);
  });
});

describe("parseNodeVersionFile", () => {
  it("reads full and partial versions, partial parts meaning the newest release", () => {
    expect(parseNodeVersionFile("22\n")).toEqual({ raw: "22", version: [22, Infinity, Infinity] });
    expect(parseNodeVersionFile("v22.11.0\r\n")).toEqual({ raw: "v22.11.0", version: [22, 11, 0] });
    expect(parseNodeVersionFile("# pinned for CI\n\n 24.1 # comment\n")).toEqual({
      raw: "24.1",
      version: [24, 1, Infinity],
    });
  });

  it.each(["lts/*", "lts/jod", "node", "system", "", "\n# only a comment\n"])("ignores %j", (text) => {
    expect(parseNodeVersionFile(text)).toBeUndefined();
  });

  it("treats a bare major as its newest release when comparing", () => {
    const range = parseNodeRange(">=22.12")!;
    expect(rangeAllows(range, parseNodeVersionFile("22")!.version)).toBe(true);
    expect(rangeAllows(range, parseNodeVersionFile("22.11")!.version)).toBe(false);
    expect(rangeAllows(parseNodeRange("=22.12.0")!, parseNodeVersionFile("22")!.version)).toBe(false);
  });
});
