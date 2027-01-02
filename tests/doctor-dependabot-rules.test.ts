import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { doctorAnnotations } from "../src/commands/annotations.js";
import { formatDoctorMarkdown, formatDoctorReport, runDoctor } from "../src/commands/doctor.js";
import { planFix } from "../src/commands/fix.js";
import { findingsFor } from "../src/commands/sarif.js";
import { dependabotYmlText } from "../src/templates/github.js";
import {
  analyzeDependabot,
  checkDependabotRules,
  DEPENDABOT_ECOSYSTEMS,
  DEPENDABOT_INTERVALS,
} from "../src/utils/dependabot.js";

const VALID = `version: 2
updates:
  - package-ecosystem: npm
    directory: "/"
    schedule:
      interval: weekly
`;

async function repoWith(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ossready-dependabot-"));
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  return dir;
}

const problems = (text: string) => analyzeDependabot(text).problems;
const kinds = (text: string) => problems(text).map((p) => p.kind);
const entry = (eco = "npm", dir = "/", extra = "") =>
  `  - package-ecosystem: ${eco}\n    directory: "${dir}"\n    schedule:\n      interval: weekly\n${extra}`;

describe("analyzeDependabot", () => {
  it("accepts the scaffolded config, this repository's config, comments, CRLF and a document start", async () => {
    expect(analyzeDependabot(dependabotYmlText())).toEqual({
      updates: 2,
      problems: [],
    });
    expect(problems(await readFile(new URL("../.github/dependabot.yml", import.meta.url), "utf8"))).toEqual([]);
    expect(problems("---\n" + ("# comment\n" + VALID).replace(/\n/g, "\r\n"))).toEqual([]);
    expect(problems(VALID.replace(/^  /gm, "").replace("version: 2", "version: 2 # syntax"))).toEqual([]);
  });

  it.each(DEPENDABOT_ECOSYSTEMS)("accepts documented ecosystem %s", (eco) => {
    expect(problems("version: 2\nupdates:\n" + entry(eco))).toEqual([]);
  });

  it("includes the ecosystems in GitHub's reference and excludes package manager aliases", () => {
    for (const eco of [
      "bundler",
      "bun",
      "cargo",
      "composer",
      "devcontainers",
      "docker",
      "docker-compose",
      "dotnet-sdk",
      "elm",
      "gitsubmodule",
      "github-actions",
      "gomod",
      "gradle",
      "helm",
      "maven",
      "mix",
      "npm",
      "nuget",
      "pip",
      "pub",
      "swift",
      "terraform",
      "opentofu",
      "uv",
    ]) {
      expect(DEPENDABOT_ECOSYSTEMS).toContain(eco);
    }
    for (const [alias, expected] of [
      ["pipenv", "pip"],
      ["poetry", "pip"],
      ["pip-compile", "pip"],
      ["yarn", "npm"],
      ["pnpm", "npm"],
    ]) {
      const p = problems(VALID.replace("package-ecosystem: npm", `package-ecosystem: ${alias}`));
      expect(p).toEqual([expect.objectContaining({ kind: "invalid-ecosystem", line: 3 })]);
      expect(p[0]!.message).toContain(`use "${expected}" instead`);
    }
  });

  it.each(["", "# only a comment\n"])("flags missing required keys in an empty file %j", (text) => {
    expect(kinds(text)).toEqual(["invalid-version", "invalid-updates"]);
  });

  it("flags missing or incorrect versions", () => {
    expect(problems(VALID.replace("version: 2\n", ""))).toEqual([
      expect.objectContaining({
        kind: "invalid-version",
        message: expect.stringContaining("no top-level"),
      }),
    ]);
    for (const v of ["1", "3", "", "null", "[2]", "{a: 2}"]) {
      expect(problems(VALID.replace("version: 2", `version: ${v}`))).toEqual([
        expect.objectContaining({ kind: "invalid-version", line: 1 }),
      ]);
    }
  });

  it("flags missing, empty or non-list updates", () => {
    expect(kinds("version: 2\n")).toEqual(["invalid-updates"]);
    for (const v of ["", "null", "[]", "npm", "{}", "\n  package-ecosystem: npm"]) {
      expect(problems(`version: 2\nupdates: ${v}\n`).map((p) => [p.kind, p.line])).toEqual([["invalid-updates", 2]]);
    }
    expect(kinds("version: 2\nupdates:\n  - npm\n  -\n")).toEqual(["invalid-entry", "invalid-entry"]);
    expect(kinds("- npm\n")).toEqual(["invalid-document"]);
  });

  it("flags missing and unsupported ecosystems with line numbers", () => {
    expect(problems(VALID.replace("package-ecosystem: npm\n    ", "")).map((p) => [p.kind, p.line])).toEqual([
      ["invalid-ecosystem", 3],
    ]);
    expect(kinds(VALID.replace("package-ecosystem: npm", "package-ecosystem:"))).toEqual(["invalid-ecosystem"]);
    expect(kinds(VALID.replace("package-ecosystem: npm", "package-ecosystem: node"))).toEqual(["invalid-ecosystem"]);
  });

  it("requires exactly one of directory and directories", () => {
    expect(kinds(VALID.replace('    directory: "/"\n', ""))).toEqual(["invalid-directory"]);
    expect(kinds(VALID.replace('    directory: "/"', '    directory: "/"\n    directories: ["/docs"]'))).toEqual([
      "invalid-directory",
    ]);
    for (const d of [
      "directory:",
      'directory: ""',
      "directory: [/a]",
      "directories: []",
      "directories: /a",
      "directories: [null]",
    ]) {
      expect(kinds(VALID.replace('directory: "/"', d))).toEqual(["invalid-directory"]);
    }
    expect(problems(VALID.replace('directory: "/"', 'directories:\n      - "/"\n      - "/packages/*"'))).toEqual([]);
    expect(problems(VALID.replace('directory: "/"', 'directories: ["/", "/docs"]'))).toEqual([]);
  });

  it("checks schedule intervals, cron expressions and days", () => {
    for (const interval of DEPENDABOT_INTERVALS.filter((i) => i !== "cron")) {
      expect(problems(VALID.replace("interval: weekly", `interval: ${interval}`))).toEqual([]);
    }
    expect(kinds(VALID.replace("    schedule:\n      interval: weekly\n", ""))).toEqual(["invalid-schedule"]);
    expect(kinds(VALID.replace("      interval: weekly\n", ""))).toEqual(["invalid-schedule"]);
    expect(kinds(VALID.replace("interval: weekly", "interval: hourly"))).toEqual(["invalid-schedule"]);
    expect(problems(VALID.replace("interval: weekly", "interval: cron")).map((p) => [p.kind, p.line])).toEqual([
      ["invalid-schedule", 6],
    ]);
    expect(kinds(VALID.replace("interval: weekly", 'interval: cron\n      cronjob: ""'))).toEqual(["invalid-schedule"]);
    expect(problems(VALID.replace("interval: weekly", 'interval: cron\n      cronjob: "0 9 * * *"'))).toEqual([]);
    expect(problems(VALID.replace("interval: weekly", "interval: cron\n      cronjob: every day at 5pm"))).toEqual([]);
    for (const day of ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]) {
      expect(problems(VALID + `      day: "${day}"\n`)).toEqual([]);
    }
    for (const day of ["mon", "funday", "1", ""]) {
      expect(problems(VALID + `      day: ${day}\n`).map((p) => [p.kind, p.line])).toEqual([["invalid-day", 7]]);
    }
  });

  it("flags duplicate ecosystem, directory and target-branch combinations", () => {
    const dup = "version: 2\nupdates:\n" + entry() + entry();
    const p = problems(dup);
    expect(p.map((x) => [x.kind, x.line])).toEqual([["duplicate-update", 8]]);
    expect(p[0]!.message).toContain("updates[0] (line 3)");
    expect(problems("version: 2\nupdates:\n" + entry() + entry("npm", "/", "    target-branch: develop\n"))).toEqual(
      [],
    );
    expect(
      kinds(
        "version: 2\nupdates:\n" +
          entry("npm", "/app/", "    target-branch: develop\n") +
          entry("npm", "/app", "    target-branch: develop\n"),
      ),
    ).toEqual(["duplicate-update"]);
    expect(problems("version: 2\nupdates:\n" + entry() + entry("docker") + entry("npm", "/docs"))).toEqual([]);
    const overlap = VALID + entry("npm", "/docs").replace('directory: "/docs"', 'directories: ["/docs", "/"]');
    expect(kinds(overlap)).toEqual(["duplicate-update"]);
  });

  it("flags unknown top-level keys and accepts documented optional ones", () => {
    expect(
      problems(VALID + "registries: {}\nenable-beta-ecosystems: false\nupdate: []\n").map((p) => [p.kind, p.line]),
    ).toEqual([["unknown-key", 9]]);
  });

  it("supports flow-style YAML and inherited multi-ecosystem schedules", () => {
    const flow =
      'version: 2\nupdates: [{package-ecosystem: "npm", directories: ["/", "/docs"], schedule: {interval: "weekly", day: friday}}]\n';
    expect(analyzeDependabot(flow)).toEqual({ updates: 1, problems: [] });
    expect(kinds(flow.replace('interval: "weekly"', "interval: cron"))).toEqual(["invalid-schedule"]);
    expect(problems(VALID.replace("schedule:\n      interval: weekly", "schedule: {interval: daily}"))).toEqual([]);
    const multi = `version: 2
multi-ecosystem-groups:
  infrastructure:
    schedule:
      interval: weekly
updates:
  - package-ecosystem: docker
    directory: "/"
    patterns: ["nginx"]
    multi-ecosystem-group: infrastructure
`;
    expect(problems(multi)).toEqual([]);
    expect(problems(multi.replace("interval: weekly", "interval: cron")).map((p) => [p.kind, p.line])).toEqual([
      ["invalid-schedule", 5],
    ]);
    expect(kinds(multi.replace("multi-ecosystem-group: infrastructure", "multi-ecosystem-group: missing"))).toEqual([
      "invalid-schedule",
    ]);
  });

  it("resolves YAML anchors, aliases and merge keys", () => {
    const text = `version: 2
updates:
  - &base
    package-ecosystem: npm
    directory: "/"
    schedule: &weekly
      interval: weekly
  - <<: *base
    directory: /docs
  - package-ecosystem: docker
    directory: "/"
    schedule: *weekly
`;
    expect(problems(text)).toEqual([]);
  });

  it("reports malformed flow collections", () => {
    expect(kinds(VALID.replace('directory: "/"', 'directories: ["/"'))).toContain("invalid-document");
  });
});

describe("doctor dependabot-rules check", () => {
  it("passes the config ossready scaffolds", async () => {
    const dir = await repoWith({
      ".github/dependabot.yml": dependabotYmlText(),
    });
    const report = await runDoctor(dir);
    expect(report.results.find((r) => r.id === "dependabot-rules")).toMatchObject({
      ok: true,
      level: "recommended",
      foundAt: ".github/dependabot.yml",
    });
    expect(formatDoctorReport(report)).toContain("✔ Dependabot config GitHub can run (2 update entries)");
  });

  it("is skipped, and not counted, without a config", async () => {
    const dir = await repoWith({ "README.md": "# hi\n" });
    const report = await runDoctor(dir);
    expect(report.results.some((r) => r.id === "dependabot-rules")).toBe(false);
    expect(report.results.find((r) => r.id === "dependabot")?.ok).toBe(false);
    expect(report.dependabotRules).toEqual({
      status: "skipped",
      reason: "no .github/dependabot.yml or .github/dependabot.yaml",
    });
    expect(formatDoctorReport(report)).toContain("Dependabot config: skipped — no .github/dependabot.yml");
    expect(formatDoctorMarkdown(report)).toContain(
      "- Dependabot config (`dependabot-rules`): no .github/dependabot.yml",
    );
  });

  it("reports every problem in a .yaml config with file and line, including SARIF and annotations", async () => {
    const bad = VALID.replace("version: 2", "version: 1").replace("package-ecosystem: npm", "package-ecosystem: node");
    const dir = await repoWith({ ".github/dependabot.yaml": bad });
    const report = await runDoctor(dir);
    const r = report.results.find((x) => x.id === "dependabot-rules");
    expect(report.results.find((x) => x.id === "dependabot")?.ok).toBe(true);
    expect(r?.ok).toBe(false);
    expect(r?.detail).toContain(".github/dependabot.yaml line 1:");
    expect(r?.detail).toContain(".github/dependabot.yaml line 3:");
    expect(formatDoctorReport(report)).toContain("⚠ Dependabot config GitHub can run — 2 problems:");
    expect(formatDoctorMarkdown(report)).toContain(
      "| ⚠️ | Dependabot config GitHub can run (`dependabot-rules`) | recommended |",
    );
    const findings = findingsFor(r!, report);
    expect(findings).toEqual([
      expect.objectContaining({ path: ".github/dependabot.yaml", line: 1 }),
      expect.objectContaining({ path: ".github/dependabot.yaml", line: 3 }),
    ]);
    expect(findings.every((f) => !f.message.includes("`"))).toBe(true);
    expect(new Set(findings.map((f) => f.key)).size).toBe(2);
    expect(
      doctorAnnotations(report, { cwd: report.directory }).filter((a) => a.checkId === "dependabot-rules"),
    ).toEqual([
      expect.objectContaining({
        command: "warning",
        file: ".github/dependabot.yaml",
        line: 1,
      }),
      expect.objectContaining({
        command: "warning",
        file: ".github/dependabot.yaml",
        line: 3,
      }),
    ]);
  });

  it("uses dependabot.yml first when both files exist and reports an unreadable config", async () => {
    const both = await repoWith({
      ".github/dependabot.yml": VALID,
      ".github/dependabot.yaml": "",
    });
    expect(await checkDependabotRules(both)).toEqual({
      status: "checked",
      file: ".github/dependabot.yml",
      updates: 1,
      problems: [],
    });
    const dir = await repoWith({});
    await mkdir(join(dir, ".github", "dependabot.yml"), { recursive: true });
    expect(await checkDependabotRules(dir)).toMatchObject({
      status: "checked",
      problems: [{ kind: "unreadable", file: ".github/dependabot.yml" }],
    });
  });

  it("gives missing top-level keys a SARIF location without a line", async () => {
    const dir = await repoWith({
      ".github/dependabot.yml": VALID.replace("version: 2\n", ""),
    });
    const report = await runDoctor(dir);
    const r = report.results.find((x) => x.id === "dependabot-rules")!;
    const findings = findingsFor(r, report);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ path: ".github/dependabot.yml" });
    expect(findings[0]!.line).toBeUndefined();
  });

  it("can be filtered out like the other conditional checks", async () => {
    const dir = await repoWith({ ".github/dependabot.yml": "" });
    const report = await runDoctor(dir, { skip: "dependabot-rules" });
    expect(report.results.some((r) => r.id === "dependabot-rules")).toBe(false);
    expect(report.dependabotRules).toMatchObject({ status: "skipped" });
  });

  it("is report-only: --fix leaves the Dependabot config alone", async () => {
    const bad = VALID.replace("version: 2", "version: 1");
    const dir = await repoWith({ ".github/dependabot.yml": bad });
    const plan = await planFix(await runDoctor(dir));
    expect(plan.skipped.find((s) => s.id === "dependabot-rules")?.reason).toMatch(
      /^fix the Dependabot config by hand so GitHub can run it: /,
    );
    expect(plan.files.some((f) => f.path.includes("dependabot"))).toBe(false);
    expect(await readFile(join(dir, ".github/dependabot.yml"), "utf8")).toBe(bad);
  });
});
