import { spawnSync } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initCommand } from "../src/commands/init.js";
import type { InitFlags } from "../src/commands/init.js";

let temp: string;
let logs: string[];

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), "ossready-init-dry-"));
  logs = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(temp, { recursive: true, force: true });
});

const flags: InitFlags = { name: "demo", githubOwner: "octo" };
const modes = [true, false];

async function snapshot(
  dir: string,
  prefix = "",
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of (await readdir(dir)).sort()) {
    const path = join(dir, entry);
    const rel = prefix + entry;
    const info = await lstat(path);
    if (info.isSymbolicLink()) result[rel] = "<symlink>";
    else if (info.isDirectory()) {
      result[rel + "/"] = "<directory>";
      Object.assign(result, await snapshot(path, rel + "/"));
    } else result[rel] = await readFile(path, "utf8");
  }
  return result;
}

async function errorOf(dir: string, extra: InitFlags = {}): Promise<string> {
  try {
    await initCommand(dir, { ...flags, ...extra });
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("Expected init to fail");
}

describe("ossready init preflight and dry run", () => {
  it("dry run rejects a non-empty directory with the same error as a real run", async () => {
    const dir = join(temp, "demo");
    await mkdir(join(dir, ".git"), { recursive: true });
    await writeFile(join(dir, "README.md"), "original\n");
    const before = await snapshot(temp);

    const dry = await errorOf(dir, { dryRun: true });
    const real = await errorOf(dir);
    expect(dry).toBe(
      `Directory "${dir}" is not empty. Use --force to overwrite existing files, or choose an empty directory.`,
    );
    expect(real).toBe(dry);
    expect(logs).toEqual([]);
    expect(await snapshot(temp)).toEqual(before);

    const cli = resolve("dist/cli.js");
    const run = spawnSync(
      process.execPath,
      [cli, "init", dir, "--yes", "--dry-run", "--github-owner", "octo"],
      {
        encoding: "utf8",
      },
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("is not empty");
    expect(run.stdout).not.toContain("Would write");
  });

  it("forced dry run lists overwritten files separately and leaves them unchanged", async () => {
    const dir = join(temp, "demo");
    await mkdir(join(dir, ".github"), { recursive: true });
    await writeFile(join(dir, "README.md"), "original\n");
    await writeFile(join(dir, ".github", "CODEOWNERS"), "* @someone\n");
    await writeFile(join(dir, "notes.txt"), "keep\n");
    const before = await snapshot(temp);

    await initCommand(dir, { ...flags, force: true, dryRun: true });
    const out = logs.join("\n");
    expect(out).toContain(
      "Would overwrite (2):\n    ~ README.md\n    ~ .github/CODEOWNERS\n",
    );
    expect(out).toContain("Would write (35):");
    expect(out).not.toContain("    + README.md\n");
    expect(await snapshot(temp)).toEqual(before);

    logs = [];
    await initCommand(dir, { ...flags, force: true });
    expect(logs.join("\n")).toContain("Created (35):");
    expect(logs.join("\n")).toContain("Overwritten (2):");
    expect(await readFile(join(dir, "notes.txt"), "utf8")).toBe("keep\n");

    logs = [];
    await initCommand(dir, { ...flags, force: true, dryRun: true });
    expect(logs.join("\n")).toContain("Would overwrite (37):");
    expect(logs.join("\n")).not.toContain("Would write (");
  });

  it.each(modes)(
    "rejects targets that are files or inside files (dry run: %s)",
    async (dryRun) => {
      const file = join(temp, "afile");
      await writeFile(file, "keep");
      const before = await snapshot(temp);

      expect(await errorOf(file, { dryRun, force: true })).toBe(
        `Cannot scaffold into "${file}": it is not a directory.`,
      );
      const child = join(file, "nested", "demo");
      expect(await errorOf(child, { dryRun, force: true })).toBe(
        `Cannot scaffold into "${child}": "${file}" is not a directory.`,
      );
      expect(await snapshot(temp)).toEqual(before);
    },
  );

  it.each(modes)(
    "rejects conflicting scaffold paths before writing (dry run: %s)",
    async (dryRun) => {
      const dir = join(temp, "demo");
      await mkdir(dir);
      await writeFile(join(dir, "LICENSE"), "my license\n");
      await writeFile(join(dir, ".github"), "not a directory\n");
      await mkdir(join(dir, "package.json"));
      const before = await snapshot(temp);

      const error = await errorOf(dir, { dryRun, force: true, git: true });
      expect(error).toContain(
        ".github is not a directory; a directory is needed here",
      );
      expect(error).toContain(
        "package.json is a directory; a file is needed here",
      );
      expect(error).toContain("No files were written.");
      expect(error.split(".github is not a directory")).toHaveLength(2);
      expect(await snapshot(temp)).toEqual(before);
    },
  );

  it("does not create directories when an email is invalid", async () => {
    const dir = join(temp, "parent", "demo");
    await expect(
      initCommand(dir, { ...flags, cocEmail: "bad" }),
    ).rejects.toThrow(/Invalid --coc-email/);
    await expect(
      initCommand(dir, { ...flags, securityEmail: "bad" }),
    ).rejects.toThrow(/Invalid --security-email/);
    expect(await readdir(temp)).toEqual([]);
  });

  it("creates nested directories and accepts directories containing only system noise", async () => {
    const nested = join(temp, "parent", "demo");
    await initCommand(nested, { ...flags, dryRun: true });
    expect(await readdir(temp)).toEqual([]);
    await initCommand(nested, flags);
    expect(await readFile(join(nested, "README.md"), "utf8")).toContain(
      "# demo",
    );

    const noise = join(temp, "noise");
    await mkdir(noise);
    await writeFile(join(noise, ".DS_Store"), "");
    await initCommand(noise, { ...flags, dryRun: true });
    await initCommand(noise, flags);
    expect(await readdir(noise)).toContain("package.json");
  });

  describe.skipIf(process.platform === "win32")("symbolic links", () => {
    it("follows links to directories and files", async () => {
      const real = join(temp, "real");
      const linked = join(temp, "linked");
      const github = join(temp, "github-files");
      const readme = join(temp, "shared-readme.md");
      await mkdir(real);
      await mkdir(github);
      await symlink(real, linked);
      await initCommand(linked, flags);
      expect(await readdir(real)).toContain("package.json");

      await rm(join(real, ".github"), { recursive: true });
      await symlink(github, join(real, ".github"));
      await rm(join(real, "README.md"));
      await symlink(readme, join(real, "README.md"));

      logs = [];
      await initCommand(linked, { ...flags, force: true, dryRun: true });
      expect(logs.join("\n")).toContain("    + README.md");
      await initCommand(linked, { ...flags, force: true });
      expect(await readFile(readme, "utf8")).toContain("# demo");
      expect(await readdir(github)).toContain("CODEOWNERS");

      logs = [];
      await initCommand(linked, { ...flags, force: true, dryRun: true });
      expect(logs.join("\n")).toContain("    ~ README.md");
    });

    it.each(modes)(
      "reports broken links and loops before writing (dry run: %s)",
      async (dryRun) => {
        const broken = join(temp, "broken");
        await symlink(join(temp, "missing"), broken);
        expect(await errorOf(broken, { dryRun, force: true })).toContain(
          "is a broken symbolic link",
        );
        expect(
          await errorOf(join(broken, "demo"), { dryRun, force: true }),
        ).toContain("is a broken symbolic link");

        const dir = join(temp, "demo");
        await mkdir(dir);
        await symlink(join(temp, "missing"), join(dir, ".github"));
        await symlink(join(dir, "package.json"), join(dir, "package.json"));
        const before = await snapshot(temp);
        const error = await errorOf(dir, { dryRun, force: true });
        expect(error).toContain(
          ".github is a broken symbolic link; a directory is needed here",
        );
        expect(error).toContain("package.json is a symbolic link loop");
        expect(await snapshot(temp)).toEqual(before);
      },
    );
  });
});
