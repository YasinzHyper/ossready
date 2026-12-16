import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { doctorAnnotations } from "../src/commands/annotations.js";
import { formatDoctorMarkdown, formatDoctorReport, runDoctor } from "../src/commands/doctor.js";
import { applyFix, formatFixPlan, planFix } from "../src/commands/fix.js";
import { findingsFor } from "../src/commands/sarif.js";
import { fundingYmlText } from "../src/templates/funding.js";
import { analyzeFunding, formatFundingProblem, isFundingPlaceholder } from "../src/utils/funding.js";

async function repoWith(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ossready-funding-"));
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  return dir;
}

async function fundingResult(files: Record<string, string>) {
  const dir = await repoWith(files);
  const report = await runDoctor(dir);
  const r = report.results.find((x) => x.id === "funding-links");
  return { r, report, dir };
}

describe("analyzeFunding", () => {
  it("reads scalar, flow-list and block-list values, ignoring comments and blank lines", () => {
    const text = [
      "# Sponsor us",
      "---",
      "github: [octocat, 'surftocat'] # two maintainers",
      "patreon: octocat",
      'tidelift: "npm/octo-package"',
      "custom:",
      '  - "https://www.paypal.me/octocat"',
      "  - https://octocat.com/donate#monthly",
      "",
      "ko_fi:   # not set up yet",
      "liberapay: ~",
    ].join("\n");
    expect(analyzeFunding(text)).toEqual({
      entries: 6,
      platforms: ["github", "patreon", "tidelift", "custom"],
      problems: [],
    });
  });

  it("accepts every platform GitHub documents", () => {
    const text = [
      "community_bridge: my-project",
      "github: octocat",
      "issuehunt: octocat",
      "ko_fi: octocat",
      "liberapay: octocat",
      "open_collective: octocat",
      "patreon: octocat",
      "tidelift: pypi/octo-package",
      "polar: octocat",
      "buy_me_a_coffee: octocat",
      "thanks_dev: u/gh/octocat",
      "custom: https://octocat.com",
    ].join("\r\n");
    const a = analyzeFunding(`\uFEFF${text}\r\n`);
    expect(a.problems).toEqual([]);
    expect(a.platforms).toHaveLength(12);
  });

  it("finds no platform in ossready's no-owner placeholder, and github in the owner template", () => {
    expect(analyzeFunding(fundingYmlText())).toEqual({ entries: 0, platforms: [], problems: [] });
    expect(analyzeFunding(fundingYmlText({ githubOwner: "octocat" }))).toEqual({
      entries: 1,
      platforms: ["github"],
      problems: [],
    });
  });

  it("counts platforms written with no value as entries without a platform", () => {
    expect(analyzeFunding("github:\npatreon: ''\n")).toEqual({ entries: 2, platforms: [], problems: [] });
  });

  it("accepts older GitHub usernames that end with a hyphen or contain --", () => {
    const a = analyzeFunding("github: [sindresorhus, Qix-, old--name]");
    expect(a.problems).toEqual([]);
    expect(a.platforms).toEqual(["github"]);
    const bad = analyzeFunding("github: [-leading, " + "a".repeat(40) + "]");
    expect(bad.problems.map((p) => [p.kind, p.value])).toEqual([
      ["invalid-username", "-leading"],
      ["invalid-username", "a".repeat(40)],
    ]);
  });

  it("reports each problem with its line, in file order", () => {
    const text = [
      "github: [@octocat, ok-user, YOUR_GITHUB_USERNAME]",
      "Patreon: someone",
      "paypal: me",
      "custom: [paypal.me/octocat, 'https://ok.example.org/give']",
      "patreon: [a, b]",
      "tidelift: octo-package",
      "ko_fi: <username>",
      "github: other",
      "  stray text",
    ].join("\n");
    const a = analyzeFunding(text);
    expect(a.problems.map((p) => [p.line, p.kind, p.value])).toEqual([
      [1, "invalid-username", "@octocat"],
      [1, "placeholder-value", "YOUR_GITHUB_USERNAME"],
      [2, "unknown-platform", "Patreon"],
      [3, "unknown-platform", "paypal"],
      [4, "invalid-url", "paypal.me/octocat"],
      [5, "too-many-values", "patreon"],
      [6, "invalid-tidelift", "octo-package"],
      [7, "placeholder-value", "<username>"],
      [8, "duplicate-platform", "github"],
      [9, "unparsed-line", "stray text"],
    ]);
    expect(a.platforms).toEqual(["github", "custom", "patreon"]);
    const reasons = a.problems.map(formatFundingProblem);
    expect(reasons[2]).toBe("line 2: key Patreon is not a platform GitHub supports; keys are lowercase (`patreon`)");
    expect(reasons[3]).toBe("line 3: key paypal is not a platform GitHub supports; put PayPal links under `custom`");
    expect(reasons[5]).toBe("line 5: key patreon has 2 values but takes one username");
  });

  it("caps github and custom at four values", () => {
    const a = analyzeFunding("github: [a, b, c, d, e]\ncustom: [https://a.io, https://b.io, https://c.io, https://d.io]\n");
    expect(a.problems.map((p) => [p.line, p.kind])).toEqual([[1, "too-many-values"]]);
    expect(formatFundingProblem(a.problems[0]!)).toBe("line 1: key github has 5 values but GitHub takes at most 4");
  });

  it("suggests the supported spelling for common wrong keys", () => {
    const reasons = analyzeFunding("buymeacoffee: x\nko-fi: x\nopencollective: x\ngithub_sponsors: x\n").problems.map(
      (p) => p.reason,
    );
    expect(reasons).toEqual([
      "is not a platform GitHub supports; use `buy_me_a_coffee`",
      "is not a platform GitHub supports; use `ko_fi`",
      "is not a platform GitHub supports; use `open_collective`",
      "is not a platform GitHub supports; use `github`",
    ]);
  });
});

describe("isFundingPlaceholder", () => {
  it("spots template values but not real accounts", () => {
    for (const v of ["YOUR_GITHUB_USERNAME", "your-username", "USERNAME", "<owner>", "[name]", "LINK1", "PLATFORM-NAME/PACKAGE-NAME", "https://example.com/donate"]) {
      expect(isFundingPlaceholder(v), v).toBe(true);
    }
    for (const v of ["octocat", "yourdon", "npm/left-pad", "https://opencollective.com/acme", "username-42"]) {
      expect(isFundingPlaceholder(v), v).toBe(false);
    }
  });
});

describe("doctor funding-links check", () => {
  it("passes with a supported platform and names the file", async () => {
    const { r, report } = await fundingResult({ ".github/FUNDING.yml": "github: [octocat]\n" });
    expect(r).toMatchObject({ ok: true, foundAt: ".github/FUNDING.yml", level: "recommended", group: "funding-links" });
    expect(formatDoctorReport(report)).toContain("✔ Funding links GitHub can show (github)");
  });

  it("is skipped without a funding file (the funding check fails instead)", async () => {
    const { r, report } = await fundingResult({ "README.md": "# hi\n" });
    expect(r).toBeUndefined();
    expect(report.results.find((x) => x.id === "funding")?.ok).toBe(false);
    expect(report.fundingLinks).toEqual({ status: "skipped", reason: "no .github/FUNDING.yml" });
    expect(formatDoctorReport(report)).toContain("Funding links: skipped — no .github/FUNDING.yml");
    expect(formatDoctorMarkdown(report)).toContain("Funding links (`funding-links`)");
  });

  it("reads the .yaml spelling the funding check found", async () => {
    const { r } = await fundingResult({ ".github/FUNDING.yaml": "custom: https://acme.dev/sponsor\n" });
    expect(r).toMatchObject({ ok: true, foundAt: ".github/FUNDING.yaml" });
  });

  it("fails an all-comment file: GitHub shows no Sponsor button", async () => {
    const { r, report } = await fundingResult({ ".github/FUNDING.yml": fundingYmlText() });
    expect(r?.ok).toBe(false);
    expect(r?.detail).toContain(
      ".github/FUNDING.yml lists no funding platform with a value, so GitHub shows no Sponsor button. List at least one platform",
    );
    const text = formatDoctorReport(report);
    expect(text).toContain("Funding links (.github/FUNDING.yml, recommended):");
    expect(text).toContain("⚠ Funding links GitHub can show — 1 problem:");
    expect(report.missingRecommended).toBeGreaterThan(0);
  });

  it("fails on problems even when another platform works, and points SARIF and annotations at the line", async () => {
    const { r, report } = await fundingResult({ ".github/FUNDING.yml": "github: octocat\ncustom: www.acme.dev\n" });
    expect(r?.ok).toBe(false);
    expect(r?.detail).toContain(".github/FUNDING.yml line 2: www.acme.dev is not a complete `http://` or `https://` URL");
    const findings = findingsFor(r!, report);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ path: ".github/FUNDING.yml", line: 2 });
    expect(findings[0]!.message).not.toContain("`");
    const annotations = doctorAnnotations(report, { cwd: report.directory });
    expect(annotations.find((a) => a.checkId === "funding-links")).toMatchObject({
      command: "warning",
      file: ".github/FUNDING.yml",
      line: 2,
    });
  });

  it("gives the no-platform finding its own SARIF location without a line", async () => {
    const { r, report } = await fundingResult({ ".github/FUNDING.yml": "# nothing yet\n" });
    const findings = findingsFor(r!, report);
    expect(findings).toEqual([
      expect.objectContaining({ path: ".github/FUNDING.yml", key: "no-platforms" }),
    ]);
  });

  it("can be filtered out like the other conditional checks", async () => {
    const dir = await repoWith({ ".github/FUNDING.yml": "# nothing\n" });
    const report = await runDoctor(dir, { skip: "funding-links" });
    expect(report.results.some((x) => x.id === "funding-links")).toBe(false);
    expect(report.fundingLinks).toMatchObject({ status: "skipped" });
  });
});

describe("doctor --fix and funding-links", () => {
  it("rewrites ossready's placeholder with the owner template when the owner is known", async () => {
    const dir = await repoWith({ ".github/FUNDING.yml": fundingYmlText() });
    const plan = await applyFix(await runDoctor(dir), { githubOwner: "octocat" });
    expect(plan.fundingLinks).toEqual({ path: ".github/FUNDING.yml", owner: "octocat" });
    expect(formatFixPlan(plan, false)).toContain("Added `github: [octocat]` to .github/FUNDING.yml (it listed no platforms)");
    expect(await readFile(join(dir, ".github/FUNDING.yml"), "utf8")).toBe(fundingYmlText({ githubOwner: "octocat" }));
    expect((await runDoctor(dir)).results.find((x) => x.id === "funding-links")?.ok).toBe(true);
  });

  it("appends github: [owner] to any other file with no entries, keeping its text", async () => {
    const dir = await repoWith({ ".github/FUNDING.yml": "# funding goes here" });
    await applyFix(await runDoctor(dir), { githubOwner: "octocat" });
    expect(await readFile(join(dir, ".github/FUNDING.yml"), "utf8")).toBe("# funding goes here\ngithub: [octocat]\n");
  });

  it("does not write in a dry run, and says how to pass the owner when it is unknown", async () => {
    const dir = await repoWith({ ".github/FUNDING.yml": fundingYmlText() });
    const dry = await applyFix(await runDoctor(dir), { githubOwner: "octocat", dryRun: true });
    expect(dry.fundingLinks).toEqual({ path: ".github/FUNDING.yml", owner: "octocat" });
    expect(formatFixPlan(dry, true)).toContain("Would add `github: [octocat]` to .github/FUNDING.yml");
    expect(await readFile(join(dir, ".github/FUNDING.yml"), "utf8")).toBe(fundingYmlText());
    const plan = await planFix(await runDoctor(dir));
    expect(plan.fundingLinks).toBeUndefined();
    expect(plan.skipped.find((s) => s.id === "funding-links")?.reason).toBe(
      "could not infer the GitHub owner — pass --github-owner <you> to add `github: [<you>]` to .github/FUNDING.yml",
    );
  });

  it("leaves files with entries for the maintainer, even empty ones", async () => {
    for (const content of ["github: [YOUR_GITHUB_USERNAME]\n", "github:\n", "paypal: me\n"]) {
      const dir = await repoWith({ ".github/FUNDING.yml": content });
      const plan = await planFix(await runDoctor(dir), { githubOwner: "octocat" });
      expect(plan.fundingLinks, content).toBeUndefined();
      expect(plan.skipped.find((s) => s.id === "funding-links")?.reason, content).toContain(
        "edit .github/FUNDING.yml by hand: ",
      );
      expect(await readFile(join(dir, ".github/FUNDING.yml"), "utf8")).toBe(content);
    }
  });
});
