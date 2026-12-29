import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detectBadges } from "../src/commands/badges.js";
import { doctorCommand, runDoctor } from "../src/commands/doctor.js";
import { inferScaffoldOptions } from "../src/commands/fix.js";
import { initCommand } from "../src/commands/init.js";
import { runSync } from "../src/commands/sync.js";
import { inferPromptDefaults } from "../src/prompts.js";
import { gitRemoteUrl, gitRemoteUrls, inferGithubOwnerFromGit } from "../src/utils/github.js";

let base: string;

function git(cwd: string, ...args: string[]): string {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  return execFileSync(
    "git",
    [
      "-c", "user.name=Test",
      "-c", "user.email=test@example.com",
      "-c", "commit.gpgsign=false",
      "-c", "protocol.file.allow=always",
      ...args,
    ],
    { cwd, encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

async function put(root: string, rel: string, content: string): Promise<void> {
  const file = join(root, rel);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
}

async function repo(name: string, url: string, ...initArgs: string[]): Promise<string> {
  const dir = join(base, name);
  await mkdir(dir, { recursive: true });
  git(dir, "init", "--quiet", "--initial-branch=main", ...initArgs);
  git(dir, "remote", "add", "origin", url);
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "plain-pkg", version: "1.0.0" }));
  git(dir, "add", "package.json");
  git(dir, "commit", "--quiet", "-m", "initial");
  return dir;
}

async function expectInference(dir: string, owner: string, name: string): Promise<void> {
  const { options } = await inferScaffoldOptions(dir);
  expect(options.githubOwner).toBe(owner);
  expect(options.name).toBe(name);
  expect(await detectBadges(dir, { noGitConfig: true, noParent: true })).toMatchObject({ owner, repo: name });
  expect((await runSync(dir)).options).toMatchObject({ githubOwner: owner, name });
}

const origin = "https://github.com/remote-owner/plain-repo.git";

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "ossready-git-remotes-"));
  const config = join(base, "gitconfig");
  await writeFile(config, "");
  vi.stubEnv("GIT_CONFIG_GLOBAL", config);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
  await rm(base, { recursive: true, force: true });
});

describe("Git remotes in worktrees, submodules and subdirectories", () => {
  it("uses the shared remotes of a linked worktree, with absolute or relative gitdir", async () => {
    const main = await repo("main", origin);
    git(main, "remote", "add", "upstream", "git@github.com:upstream-owner/plain-repo.git");
    const wt = join(base, "worktree");
    git(main, "worktree", "add", "--quiet", "-b", "feature", wt);

    const expected = [
      { name: "origin", url: origin },
      { name: "upstream", url: "git@github.com:upstream-owner/plain-repo.git" },
    ];
    expect(await gitRemoteUrls(wt)).toEqual(expected);
    await expectInference(wt, "remote-owner", "plain-repo");

    const target = (await readFile(join(wt, ".git"), "utf8")).trim().slice("gitdir: ".length);
    await writeFile(join(wt, ".git"), `gitdir: ${relative(wt, target)}\r\n`);
    expect(await gitRemoteUrls(wt)).toEqual(expected);
    await expectInference(wt, "remote-owner", "plain-repo");

    const nested = join(wt, "packages", "lib");
    await put(nested, "package.json", JSON.stringify({ name: "lib" }));
    await expectInference(nested, "remote-owner", "plain-repo");

    git(main, "remote", "remove", "upstream");
    await writeFile(
      join(wt, "package.json"),
      JSON.stringify({
        name: "plain-pkg",
        version: "1.0.0",
        repository: "https://github.com/wrong/repo",
        bugs: "https://github.com/wrong/repo/issues",
        homepage: "https://github.com/wrong/repo",
      }),
    );
    const links = (await runDoctor(wt)).results.find((r) => r.id === "pkg-links");
    expect(links?.ok).toBe(false);
    expect(links?.detail).toContain("the origin git remote is github.com/remote-owner/plain-repo");
  });

  it("follows a separate Git directory and a submodule without using the superproject's remote", async () => {
    const separate = await repo("separate", origin, `--separate-git-dir=${join(base, "gitdata")}`);
    await expectInference(separate, "remote-owner", "plain-repo");

    const superproject = await repo("super", "https://github.com/super-owner/super-repo.git");
    git(superproject, "submodule", "add", "--quiet", separate, "modules/sub");
    const sub = join(superproject, "modules", "sub");
    expect(await readFile(join(sub, ".git"), "utf8")).toMatch(/^gitdir: \.\.?\//);

    git(sub, "remote", "set-url", "origin", "git@github.com:sub-owner/sub-repo.git");
    await expectInference(sub, "sub-owner", "sub-repo");
    expect(await gitRemoteUrls(sub)).toEqual([
      { name: "origin", url: "git@github.com:sub-owner/sub-repo.git" },
    ]);

    git(sub, "remote", "remove", "origin");
    await mkdir(join(sub, "deep"));
    expect(await gitRemoteUrl(sub)).toBeUndefined();
    expect(await gitRemoteUrls(join(sub, "deep"))).toEqual([]);
    expect(await inferGithubOwnerFromGit(sub, { parent: true })).toBeUndefined();
  });

  it("lets doctor --fix write the enclosing repository's links into a monorepo package", async () => {
    const main = await repo("mono", origin);
    const dir = join(main, "packages", "lib");
    await put(dir, "package.json", JSON.stringify({ name: "@acme/lib", version: "1.0.0" }));
    await expectInference(dir, "remote-owner", "plain-repo");

    await doctorCommand(dir, { fix: true, check: ["pkg-links"] });
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    expect(pkg.repository).toEqual({ type: "git", url: "git+https://github.com/remote-owner/plain-repo.git" });
    expect(pkg.bugs).toEqual({ url: "https://github.com/remote-owner/plain-repo/issues" });
    expect(pkg.homepage).toBe("https://github.com/remote-owner/plain-repo#readme");
    const links = (await runDoctor(dir)).results.find((r) => r.id === "pkg-links");
    expect(links?.ok).toBe(true);
  });

  it("infers the owner for init in a new deep subdirectory", async () => {
    const main = await repo("mono", origin);
    const dir = join(main, "packages", "group", "new-lib");
    expect((await inferPromptDefaults(dir, {})).githubOwner).toBe("remote-owner");
    await initCommand(dir, {});
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    expect(pkg.homepage).toBe("https://github.com/remote-owner/new-lib#readme");
    expect(await readFile(join(dir, ".github", "CODEOWNERS"), "utf8")).toContain("@remote-owner");

    // init scaffolds a project under its own name inside another repository.
    const links = (await runDoctor(dir)).results.find((r) => r.id === "pkg-links");
    expect(links?.ok).toBe(true);

    const nested = join(main, "nested");
    await put(nested, ".git/config", "[core]\n\tbare = false\n");
    expect(await inferGithubOwnerFromGit(join(nested, "child"))).toBeUndefined();
  });

  it("ignores malformed or dangling .git files", async () => {
    const dir = join(base, "broken");
    await mkdir(dir);
    for (const content of ["", "not a git pointer", "gitdir: ", `gitdir: ${join(base, "missing")}\n`]) {
      await writeFile(join(dir, ".git"), content);
      expect(await gitRemoteUrl(dir)).toBeUndefined();
      expect(await gitRemoteUrls(dir)).toEqual([]);
    }
  });
});
