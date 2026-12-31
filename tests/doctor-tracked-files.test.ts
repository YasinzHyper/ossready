import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { doctorAnnotations } from "../src/commands/annotations.js";
import {
  formatDoctorMarkdown,
  formatDoctorReport,
  runDoctor,
} from "../src/commands/doctor.js";
import { planFix } from "../src/commands/fix.js";
import { findingsFor } from "../src/commands/sarif.js";
import {
  checkTrackedFiles,
  classifyTrackedFile,
  formatTrackedFileProblem,
  TrackedFilesCollector,
} from "../src/utils/trackedFiles.js";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function temp(init = true): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ossready-tracked-"));
  dirs.push(dir);
  if (init) git(dir, "init", "--quiet");
  return dir;
}

async function put(
  dir: string,
  path: string,
  content = "dummy\n",
): Promise<void> {
  const full = join(dir, path);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, content, "utf8");
}

const tracked = (report: Awaited<ReturnType<typeof runDoctor>>) =>
  report.results.find((r) => r.id === "tracked-files");

describe("tracked file classification", () => {
  it("flags env files and installed dependencies in any folder", () => {
    for (const path of [
      ".env",
      ".env.local",
      ".env.production",
      "apps/web/.env.test",
      ".ENV",
    ]) {
      expect(classifyTrackedFile(path), path).toEqual({ kind: "env", path });
    }
    expect(classifyTrackedFile("node_modules/a/index.js")).toEqual({
      kind: "node_modules",
      path: "node_modules/",
    });
    expect(
      classifyTrackedFile("packages/b/node_modules/a/node_modules/c/x.js"),
    ).toEqual({
      kind: "node_modules",
      path: "packages/b/node_modules/",
    });
    expect(classifyTrackedFile("node_modules")).toEqual({
      kind: "node_modules",
      path: "node_modules",
    });
  });

  it("allows templates and unrelated files", () => {
    for (const path of [
      ".env.example",
      ".env.sample",
      ".env.template",
      ".env.dist",
      ".env.defaults",
      ".env.production.example",
      "apps/web/.env.schema",
      ".env-example",
      "env.ts",
      "src/node_modules.ts",
      ".yarn/cache/a.zip",
      ".env.d/readme.txt",
    ]) {
      expect(classifyTrackedFile(path), path).toBeUndefined();
    }
  });

  it("groups dependency files and counts merge-conflict duplicates once", () => {
    const c = new TrackedFilesCollector();
    for (const p of [
      ".env",
      ".env",
      ".env.local",
      "node_modules/a.js",
      "node_modules/a.js",
      "node_modules/b.js",
    ]) {
      c.add(p);
    }
    expect(c.result()).toEqual({
      status: "checked",
      files: 4,
      problems: [
        { kind: "env", path: ".env" },
        { kind: "env", path: ".env.local" },
        { kind: "node_modules", path: "node_modules/", files: 2 },
      ],
    });
  });

  it("escapes control characters in displayed paths", () => {
    const message = formatTrackedFileProblem({
      kind: "env",
      path: "a\nb/.env",
    });
    expect(message).not.toContain("\n");
    expect(message).toContain("a\\u000ab/.env");
  });
});

describe("doctor tracked-files check", () => {
  it("fails for files already in git even when .gitignore now ignores them", async () => {
    const dir = await temp();
    const secret = "dummy-private-value-123";
    await put(dir, ".env", "TOKEN=" + secret + "\n");
    await put(dir, "apps/web/.env.production");
    await put(dir, "node_modules/a/index.js");
    await put(dir, "node_modules/b/index.js");
    git(dir, "add", "-f", ".");
    await put(dir, ".gitignore", ".env\n.env.*\nnode_modules/\n");

    const report = await runDoctor(dir);
    expect(report.results.find((r) => r.id === "gitignore-rules")?.ok).toBe(
      true,
    );
    const r = tracked(report);
    expect(r).toMatchObject({
      ok: false,
      level: "recommended",
      group: "tracked-files",
    });
    expect(r?.detail).toContain(".env is tracked by git");
    expect(r?.detail).toContain("apps/web/.env.production");
    expect(r?.detail).toContain(
      "node_modules/ is tracked by git (2 installed dependency files)",
    );
    expect(r?.detail).toContain("Rotate any secrets");
    expect(JSON.stringify(report)).not.toContain(secret);

    expect(formatDoctorReport(report)).toContain(
      "Tracked files (git index, recommended):",
    );
    expect(formatDoctorReport(report)).toContain("— 3 problems:");
    expect(formatDoctorMarkdown(report)).toContain("`tracked-files`");

    expect(findingsFor(r!, report).map((f) => f.path)).toEqual([
      ".env",
      "apps/web/.env.production",
      "node_modules/",
    ]);
    const annotations = JSON.stringify(doctorAnnotations(report, { cwd: dir }));
    expect(annotations).toContain('"file":".env"');
    expect(annotations).toContain("tracked-files");
  });

  it("leaves the files and the index alone in doctor --fix and passes after manual untracking", async () => {
    const dir = await temp();
    await put(dir, ".env");
    await put(dir, "node_modules/a/index.js");
    git(dir, "add", "-f", ".");

    const plan = await planFix(await runDoctor(dir), {});
    expect(
      plan.skipped.find((s) => s.id === "tracked-files")?.reason,
    ).toContain("git rm -r --cached");
    expect(git(dir, "ls-files")).toContain(".env");
    expect(existsSync(join(dir, ".env"))).toBe(true);

    git(dir, "rm", "-r", "--cached", "--quiet", "--", ".env", "node_modules");
    const report = await runDoctor(dir, { check: "tracked-files" });
    expect(tracked(report)?.ok).toBe(true);
    expect(existsSync(join(dir, ".env"))).toBe(true);
    expect(formatDoctorReport(report)).toContain(
      "✔ No tracked .env files or node_modules (0 tracked files)",
    );
  });

  it("ignores untracked local files and allows committed templates", async () => {
    const dir = await temp();
    await put(dir, ".env.example");
    git(dir, "add", ".env.example");
    await put(dir, ".env");
    await put(dir, "node_modules/a/index.js");
    const report = await runDoctor(dir);
    expect(tracked(report)).toMatchObject({
      ok: true,
      foundAt: "1 tracked file",
    });
  });

  it("still flags a tracked file deleted from the working tree", async () => {
    const dir = await temp();
    await put(dir, ".env");
    git(dir, "add", ".env");
    await unlink(join(dir, ".env"));
    expect(await checkTrackedFiles(dir)).toMatchObject({
      status: "checked",
      problems: [{ kind: "env", path: ".env" }],
    });
  });

  it("limits the audit to the selected subdirectory and reads linked worktrees", async () => {
    const dir = await temp();
    await put(dir, ".env");
    await put(dir, "packages/a/.env.example");
    await put(dir, "packages/b/odd name.txt");
    await put(dir, "packages/b/.env.local");
    git(dir, "add", "-f", ".");
    expect(await checkTrackedFiles(join(dir, "packages/a"))).toEqual({
      status: "checked",
      files: 1,
      problems: [],
    });
    expect(await checkTrackedFiles(join(dir, "packages/b"))).toEqual({
      status: "checked",
      files: 2,
      problems: [{ kind: "env", path: ".env.local" }],
    });

    git(
      dir,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "-m",
      "init",
    );
    const wt = join(dir, "..", dir.split(/[\\/]/).pop()! + "-wt");
    dirs.push(wt);
    git(dir, "worktree", "add", "--quiet", "--detach", wt);
    expect(await checkTrackedFiles(wt)).toMatchObject({
      status: "checked",
      problems: [
        { kind: "env", path: ".env" },
        { kind: "env", path: "packages/b/.env.local" },
      ],
    });
  });

  it.runIf(process.platform !== "win32")(
    "reads unusual file names exactly",
    async () => {
      const dir = await temp();
      const path = 'a "quote"\nü/.env';
      await put(dir, path);
      git(dir, "add", "-f", ".");
      expect(await checkTrackedFiles(dir)).toEqual({
        status: "checked",
        files: 1,
        problems: [{ kind: "env", path }],
      });
    },
  );

  it("handles listings larger than the default child process buffer", async () => {
    const dir = await temp();
    const blob = git(dir, "hash-object", "-w", "--stdin").trim();
    const lines: string[] = [];
    for (let i = 0; i < 12000; i++) {
      lines.push(
        "100644 " +
          blob +
          "\t" +
          "folder-" +
          "x".repeat(100) +
          "/" +
          String(i).padStart(5, "0") +
          ".txt",
      );
    }
    lines.push("100644 " + blob + "\tzz/.env");
    execFileSync("git", ["update-index", "--index-info"], {
      cwd: dir,
      input: lines.join("\n") + "\n",
    });
    expect(await checkTrackedFiles(dir)).toEqual({
      status: "checked",
      files: 12001,
      problems: [{ kind: "env", path: "zz/.env" }],
    });
  });

  it("caps the report at ten findings but keeps every finding in JSON and SARIF", async () => {
    const dir = await temp();
    for (let i = 0; i < 12; i++)
      await put(dir, "p" + String(i).padStart(2, "0") + "/.env");
    git(dir, "add", "-f", ".");
    const report = await runDoctor(dir, { check: "tracked-files" });
    const r = tracked(report)!;
    expect(r.detail).toContain("and 2 more");
    expect(
      report.trackedFiles.status === "checked" && report.trackedFiles.problems,
    ).toHaveLength(12);
    expect(findingsFor(r, report)).toHaveLength(12);

    const filtered = await runDoctor(dir, { skip: "tracked-files" });
    expect(tracked(filtered)).toBeUndefined();
    expect(filtered.trackedFiles.status).toBe("skipped");
  });

  it("is skipped outside a git work tree", async () => {
    const dir = await temp(false);
    await put(dir, ".env");
    const report = await runDoctor(dir);
    expect(tracked(report)).toBeUndefined();
    expect(report.trackedFiles.status).toBe("skipped");
    expect(formatDoctorReport(report)).toContain("Tracked files: skipped");
    expect(formatDoctorMarkdown(report)).toContain(
      "Tracked files (`tracked-files`)",
    );
  });
});
