import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { doctorAnnotations } from "../src/commands/annotations.js";
import { formatDoctorMarkdown, formatDoctorReport, runDoctor } from "../src/commands/doctor.js";
import { planFix } from "../src/commands/fix.js";
import { findingsFor } from "../src/commands/sarif.js";
import { gitignoreGaps, isIgnored, parseGitignore } from "../src/utils/gitignore.js";
import { gitignoreText } from "../src/templates/package.js";

async function repoWith(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ossready-gitignore-"));
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  return dir;
}

async function gitignoreResult(files: Record<string, string>) {
  const dir = await repoWith(files);
  const report = await runDoctor(dir);
  const r = report.results.find((x) => x.id === "gitignore-rules");
  return { r, report, dir };
}

describe("gitignore matcher", () => {
  it("treats common node_modules and .env patterns as ignored", () => {
    for (const pattern of ["node_modules", "node_modules/", "/node_modules", "**/node_modules", "node_modules/*", "*"]) {
      const rules = parseGitignore(pattern + "\n");
      expect(isIgnored(rules, "node_modules/example-pkg/index.js"), pattern).toBe(true);
    }
    for (const pattern of [".env", ".env*", "/.env", "**/.env", "*.env"]) {
      const rules = parseGitignore(pattern + "\n");
      expect(isIgnored(rules, ".env"), pattern).toBe(true);
    }
  });

  it("honours negation, and does not re-include a file under an ignored directory", () => {
    expect(isIgnored(parseGitignore("node_modules\n!node_modules\n"), "node_modules", true)).toBe(false);
    expect(isIgnored(parseGitignore(".env\n!.env\n"), ".env")).toBe(false);
    expect(
      isIgnored(parseGitignore("node_modules/\n!node_modules/example-pkg/index.js\n"), "node_modules/example-pkg/index.js"),
    ).toBe(true);
  });

  it("ignores comments and reports gaps", () => {
    expect(gitignoreGaps("# nothing useful\ndist/\n").map((g) => g.label)).toEqual(["node_modules", ".env"]);
    expect(gitignoreGaps(gitignoreText())).toEqual([]);
  });
});

describe("doctor gitignore-rules check", () => {
  it("passes the scaffold .gitignore", async () => {
    const { r, report } = await gitignoreResult({ ".gitignore": gitignoreText() });
    expect(r).toMatchObject({ ok: true, foundAt: ".gitignore", level: "recommended", group: "gitignore-rules" });
    expect(report.gitignoreRules).toMatchObject({ status: "checked", file: ".gitignore", gaps: [] });
    expect(formatDoctorReport(report)).toContain(".gitignore ignores dependencies and .env (node_modules, .env)");
  });

  it("is skipped without a .gitignore (the gitignore check fails instead)", async () => {
    const { r, report } = await gitignoreResult({ "README.md": "# hi\n" });
    expect(r).toBeUndefined();
    expect(report.results.find((x) => x.id === "gitignore")?.ok).toBe(false);
    expect(report.gitignoreRules).toEqual({ status: "skipped", reason: "no .gitignore" });
    expect(formatDoctorReport(report)).toContain(".gitignore rules: skipped — no .gitignore");
    expect(formatDoctorMarkdown(report)).toContain(".gitignore rules (`gitignore-rules`)");
  });

  it("fails when node_modules and .env are not ignored", async () => {
    const { r, report } = await gitignoreResult({ ".gitignore": "dist/\ncoverage/\n" });
    expect(r?.ok).toBe(false);
    expect(r?.detail).toContain(".gitignore does not ignore node_modules, so installed dependencies would be committed");
    expect(r?.detail).toContain(".gitignore does not ignore .env, so local secrets in .env would be committed");
    const text = formatDoctorReport(report);
    expect(text).toContain(".gitignore rules (.gitignore, recommended):");
    expect(text).toContain("⚠ .gitignore ignores dependencies and .env — 2 problems:");
  });

  it("fails when only .env is missing, and points SARIF at .gitignore", async () => {
    const { r, report, dir } = await gitignoreResult({ ".gitignore": "node_modules/\n" });
    expect(r?.ok).toBe(false);
    expect(r?.detail).toContain("does not ignore .env");
    expect(r?.detail).not.toContain("does not ignore node_modules");
    const findings = findingsFor(r!, report);
    expect(findings).toEqual([expect.objectContaining({ path: ".gitignore", key: "gitignore:.env" })]);
    const annotations = JSON.stringify(doctorAnnotations(report, { cwd: dir }));
    expect(annotations).toContain("\"file\":\".gitignore\"");
    expect(annotations).toContain("gitignore-rules");
  });

  it("passes when everything is ignored through a wildcard", async () => {
    const { r } = await gitignoreResult({ ".gitignore": "*\n!.env.example\n" });
    expect(r?.ok).toBe(true);
  });

  it("is report-only under doctor --fix", async () => {
    const dir = await repoWith({ ".gitignore": "dist/\n" });
    const report = await runDoctor(dir);
    const plan = await planFix(report, {});
    expect(plan.skipped.find((s) => s.id === "gitignore-rules")?.reason).toContain("add `node_modules/` and `.env`");
  });

  it("passes on ossready itself", async () => {
    const report = await runDoctor(process.cwd());
    expect(report.results.find((x) => x.id === "gitignore-rules")).toMatchObject({ ok: true });
  });
});
