import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { doctorAnnotations } from "../src/commands/annotations.js";
import { formatDoctorMarkdown, formatDoctorReport, runDoctor } from "../src/commands/doctor.js";
import { applyFix, planFix } from "../src/commands/fix.js";
import { findingsFor } from "../src/commands/sarif.js";
import { codeownersText } from "../src/templates/github.js";
import { analyzeCodeowners, ownerProblem, patternProblem } from "../src/utils/codeowners.js";

async function repoWith(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ossready-codeowners-"));
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  return dir;
}

async function codeownersResult(files: Record<string, string>) {
  const dir = await repoWith(files);
  const report = await runDoctor(dir);
  const r = report.results.find((x) => x.id === "codeowners-rules");
  return { r, report, dir };
}

describe("ownerProblem", () => {
  it("accepts @user, @org/team and email owners", () => {
    for (const owner of ["@octocat", "@Octo-Cat", "@a", "@acme/core-team", "@acme/docs_writers", "dev@example.com"]) {
      expect(ownerProblem(owner), owner).toBeUndefined();
    }
  });

  it("rejects owners GitHub cannot resolve, and template placeholders", () => {
    expect(ownerProblem("octocat")).toMatchObject({ kind: "invalid-owner" });
    expect(ownerProblem("@my_name")).toMatchObject({ kind: "invalid-owner" });
    expect(ownerProblem("@-octo")).toMatchObject({ kind: "invalid-owner" });
    expect(ownerProblem("@acme/")).toMatchObject({ kind: "invalid-owner", reason: "is not a valid @org/team-name" });
    expect(ownerProblem("@a".padEnd(42, "b"))).toMatchObject({ kind: "invalid-owner" });
    for (const owner of ["@YOUR_GITHUB_USERNAME", "@your-username", "@your-org/your-team", "@acme/your-team", "@username", "@org/team"]) {
      expect(ownerProblem(owner), owner).toMatchObject({ kind: "placeholder-owner" });
    }
  });
});

describe("patternProblem", () => {
  it("flags gitignore syntax CODEOWNERS does not support", () => {
    expect(patternProblem("!docs/")).toContain("`!` negation");
    expect(patternProblem("*.[ch]")).toContain("`[ ]` character range");
    expect(patternProblem("\\#notes.md")).toContain("escapes `#`");
    for (const ok of ["*", "/src/", "docs/**", "*.js", "apps/*/README.md"]) expect(patternProblem(ok), ok).toBeUndefined();
  });
});

describe("analyzeCodeowners", () => {
  it("counts rules and owned rules, skipping comments, blanks and trailing comments", () => {
    const a = analyzeCodeowners("# owners\n\n* @octocat # everyone\n/docs/ @acme/docs dev@example.com\n/vendor/\n");
    expect(a).toEqual({ rules: 3, ownedRules: 2, problems: [] });
  });

  it("reports each problem with its line", () => {
    const a = analyzeCodeowners("@octocat\n* @YOUR_GITHUB_USERNAME\n!dist/ @octocat\n/src/ octocat @ok\r\n");
    expect(a.rules).toBe(4);
    expect(a.ownedRules).toBe(1);
    expect(a.problems.map((p) => [p.line, p.kind, p.value])).toEqual([
      [1, "missing-pattern", "@octocat"],
      [2, "placeholder-owner", "@YOUR_GITHUB_USERNAME"],
      [3, "unsupported-pattern", "!dist/"],
      [4, "invalid-owner", "octocat"],
    ]);
  });

  it("finds no rules in ossready's no-owner placeholder", () => {
    expect(analyzeCodeowners(codeownersText())).toEqual({ rules: 0, ownedRules: 0, problems: [] });
    expect(analyzeCodeowners(codeownersText({ githubOwner: "octocat" }))).toEqual({ rules: 1, ownedRules: 1, problems: [] });
  });
});

describe("doctor codeowners-rules check", () => {
  it("does not run without a CODEOWNERS file", async () => {
    const { r, report } = await codeownersResult({});
    expect(r).toBeUndefined();
    expect(report.codeownersRules).toEqual({ status: "skipped", reason: "no CODEOWNERS file" });
    expect(formatDoctorReport(report)).toContain("CODEOWNERS rules: skipped — no CODEOWNERS file");
    expect(formatDoctorMarkdown(report)).toContain("CODEOWNERS rules (`codeowners-rules`): no CODEOWNERS file");
  });

  it("passes the CODEOWNERS ossready init writes with an owner, in any of GitHub's locations", async () => {
    for (const path of [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]) {
      const { r, report } = await codeownersResult({ [path]: codeownersText({ githubOwner: "octocat" }) });
      expect(r, path).toMatchObject({ ok: true, foundAt: path, level: "recommended", group: "codeowners-rules" });
      expect(formatDoctorReport(report)).toContain("✔ CODEOWNERS rules GitHub can apply (1 rule with owners)");
    }
  });

  it("fails a CODEOWNERS with no rules, such as the no-owner placeholder", async () => {
    const { r } = await codeownersResult({ ".github/CODEOWNERS": codeownersText() });
    expect(r?.ok).toBe(false);
    expect(r?.detail).toContain(".github/CODEOWNERS has no rules (only comments or blank lines), so GitHub requests no reviews");
    const unowned = await codeownersResult({ CODEOWNERS: "/vendor/\n" });
    expect(unowned.r?.detail).toContain("CODEOWNERS has no rule with a valid owner");
  });

  it("names each line GitHub skips, with SARIF / annotation findings at that line", async () => {
    const { r, report } = await codeownersResult({
      ".github/CODEOWNERS": "* @octocat\n@octocat\ndocs/ @YOUR_GITHUB_USERNAME\n",
    });
    expect(r?.ok).toBe(false);
    expect(r?.detail).toContain(".github/CODEOWNERS line 2: pattern @octocat is read as the path pattern");
    expect(r?.detail).toContain(
      ".github/CODEOWNERS line 3: owner @YOUR_GITHUB_USERNAME is a template placeholder, not a GitHub account",
    );
    expect(formatDoctorReport(report)).toContain("⚠ CODEOWNERS rules GitHub can apply — 2 problems:");
    const findings = findingsFor(r!, report);
    expect(findings.map((f) => [f.path, f.line])).toEqual([
      [".github/CODEOWNERS", 2],
      [".github/CODEOWNERS", 3],
    ]);
    expect(findings[0]?.message).not.toContain("`");
    const annotations = doctorAnnotations(report, { cwd: report.directory });
    expect(annotations.filter((a) => a.checkId === "codeowners-rules").map((a) => [a.command, a.file, a.line])).toEqual([
      ["warning", ".github/CODEOWNERS", 2],
      ["warning", ".github/CODEOWNERS", 3],
    ]);
  });

  it("flags CODEOWNERS files GitHub ignores because .github/ comes first", async () => {
    const { r, report } = await codeownersResult({
      ".github/CODEOWNERS": "* @octocat\n",
      CODEOWNERS: "* @someone\n",
      "docs/CODEOWNERS": "* @else\n",
    });
    expect(report.codeownersRules).toMatchObject({ file: ".github/CODEOWNERS", shadowed: ["CODEOWNERS", "docs/CODEOWNERS"] });
    expect(r?.detail).toContain("CODEOWNERS is ignored because GitHub uses .github/CODEOWNERS first");
    expect(findingsFor(r!, report).map((f) => f.path)).toEqual(["CODEOWNERS", "docs/CODEOWNERS"]);
  });

  it("can be filtered out like the other conditional checks", async () => {
    const dir = await repoWith({ ".github/CODEOWNERS": "@octocat\n" });
    const report = await runDoctor(dir, { skip: "codeowners-rules" });
    expect(report.results.some((x) => x.id === "codeowners-rules")).toBe(false);
    expect(report.codeownersRules).toMatchObject({ status: "skipped" });
  });
});

describe("doctor --fix and codeowners-rules", () => {
  it("rewrites ossready's placeholder with the owner template when the owner is known", async () => {
    const dir = await repoWith({ ".github/CODEOWNERS": codeownersText() });
    const plan = await applyFix(await runDoctor(dir), { githubOwner: "octocat" });
    expect(plan.codeowners).toEqual({ path: ".github/CODEOWNERS", owner: "octocat" });
    expect(await readFile(join(dir, ".github/CODEOWNERS"), "utf8")).toBe(codeownersText({ githubOwner: "octocat" }));
    expect((await runDoctor(dir)).results.find((x) => x.id === "codeowners-rules")?.ok).toBe(true);
  });

  it("appends a catch-all rule to any other rule-less CODEOWNERS, keeping its text", async () => {
    const dir = await repoWith({ "docs/CODEOWNERS": "# reviewers go here" });
    await applyFix(await runDoctor(dir), { githubOwner: "octocat" });
    expect(await readFile(join(dir, "docs/CODEOWNERS"), "utf8")).toBe("# reviewers go here\n* @octocat\n");
  });

  it("does not write in a dry run, and says how to pass the owner when it is unknown", async () => {
    const dir = await repoWith({ ".github/CODEOWNERS": codeownersText() });
    const dry = await applyFix(await runDoctor(dir), { githubOwner: "octocat", dryRun: true });
    expect(dry.codeowners).toEqual({ path: ".github/CODEOWNERS", owner: "octocat" });
    expect(await readFile(join(dir, ".github/CODEOWNERS"), "utf8")).toBe(codeownersText());
    const plan = await planFix(await runDoctor(dir));
    expect(plan.codeowners).toBeUndefined();
    expect(plan.skipped.find((s) => s.id === "codeowners-rules")?.reason).toBe(
      "could not infer the GitHub owner — pass --github-owner <you> to add `* @<you>` to .github/CODEOWNERS",
    );
  });

  it("leaves existing rules for the maintainer to fix", async () => {
    const dir = await repoWith({ ".github/CODEOWNERS": "* @YOUR_GITHUB_USERNAME\n" });
    const plan = await planFix(await runDoctor(dir), { githubOwner: "octocat" });
    expect(plan.codeowners).toBeUndefined();
    expect(plan.skipped.find((s) => s.id === "codeowners-rules")?.reason).toContain("edit CODEOWNERS by hand: ");
  });
});
