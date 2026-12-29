import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BADGES_END, BADGES_START } from "../src/commands/badges.js";
import { doctorCommand, runDoctor } from "../src/commands/doctor.js";
import { inferScaffoldOptions } from "../src/commands/fix.js";
import { initCommand } from "../src/commands/init.js";
import { codeOfConductText, securityMdText } from "../src/templates/index.js";
import { codeownersText } from "../src/templates/github.js";
import { fundingYmlText } from "../src/templates/funding.js";
import { inferPromptDefaults } from "../src/prompts.js";
import { ADD_LINKS_COMMAND, inferGithubOwnerFromGit } from "../src/utils/github.js";

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "ossready-no-owner-"));
}

async function put(root: string, rel: string, content: string): Promise<void> {
  const full = join(root, rel);
  await mkdir(join(full, ".."), { recursive: true });
  await writeFile(full, content, "utf8");
}

function remote(url: string): string {
  return `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`;
}

function quiet(): string[] {
  const logs: string[] = [];
  vi.spyOn(console, "log").mockImplementation((msg: unknown) => {
    logs.push(String(msg));
  });
  return logs;
}

async function readPkg(dir: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as Record<string, unknown>;
}

/** Point git's global config at an empty (or given) file so the machine's `github.user` never leaks in. */
async function isolateGitConfig(content?: string): Promise<void> {
  const file = join(await tempDir(), "gitconfig");
  if (content !== undefined) await writeFile(file, content, "utf8");
  vi.stubEnv("GIT_CONFIG_GLOBAL", file);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
}

beforeEach(async () => {
  await isolateGitConfig();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
});

describe("ossready init without a GitHub owner", () => {
  it("explains how to add the links, and doctor --fix --github-owner makes doctor --strict pass", async () => {
    const dir = join(await tempDir(), "no-owner-app");
    const logs = quiet();
    await initCommand(dir, { name: "no-owner-app" });

    const out = logs.join("\n");
    expect(ADD_LINKS_COMMAND).toBe("ossready doctor --fix --github-owner <you>");
    expect(out).toContain("No GitHub owner was given or found");
    expect(out).toContain("without CI, CodeQL or Scorecard");
    expect(out).toContain(ADD_LINKS_COMMAND);
    expect(out).not.toContain("GitHub owner: ");

    const pkg = await readPkg(dir);
    expect(pkg.repository).toBeUndefined();
    expect(pkg.bugs).toBeUndefined();
    expect(pkg.homepage).toBeUndefined();

    // README gets the badges that don't need an owner, between the managed markers.
    const readme = await readFile(join(dir, "README.md"), "utf8");
    expect(readme.startsWith(`# no-owner-app\n\n${BADGES_START}\n`)).toBe(true);
    expect(readme).toContain(BADGES_END);
    expect(readme).toContain("https://img.shields.io/npm/v/no-owner-app.svg");
    expect(readme).toContain("https://img.shields.io/npm/dm/no-owner-app.svg");
    expect(readme).toContain("https://img.shields.io/badge/License-MIT-yellow.svg");
    expect(readme).not.toContain("actions/workflows/ci.yml");
    expect(readme).not.toContain("OWNER");

    // Only pkg-links, the placeholder CODEOWNERS, the all-comment FUNDING.yml
    // and the placeholder reporting contacts fail, and pkg-links names the
    // exact command to run.
    const before = await runDoctor(dir);
    expect(before.results.filter((r) => !r.ok).map((r) => r.id)).toEqual([
      "pkg-links",
      "codeowners-rules",
      "funding-links",
      "report-contacts",
    ]);
    const contacts = before.results.find((r) => r.id === "report-contacts")?.detail ?? "";
    expect(contacts).toContain("CODE_OF_CONDUCT.md line 46: conduct@example.com is a placeholder address");
    expect(contacts).toContain("SECURITY.md line 19: github.com/OWNER/ links a placeholder GitHub owner");
    expect(contacts).toContain("SECURITY.md line 21: security@example.com is a placeholder address");
    expect(before.results.find((r) => r.id === "codeowners-rules")?.detail).toContain(
      ".github/CODEOWNERS has no rules (only comments or blank lines), so GitHub requests no reviews",
    );
    expect(before.results.find((r) => r.id === "funding-links")?.detail).toContain(
      ".github/FUNDING.yml lists no funding platform with a value, so GitHub shows no Sponsor button",
    );
    expect(before.results.find((r) => r.id === "readme-badges")?.ok).toBe(true);
    const links = before.results.find((r) => r.id === "pkg-links");
    expect(links?.detail).toContain(ADD_LINKS_COMMAND);

    // Plain --fix cannot guess the owner and says how to pass it.
    const plain = quiet();
    await doctorCommand(dir, { fix: true });
    expect(plain.join("\n")).toContain(`pkg-links: could not infer the GitHub owner — run \`${ADD_LINKS_COMMAND}\``);
    expect(plain.join("\n")).toContain(
      "codeowners-rules: could not infer the GitHub owner — pass --github-owner <you> to add `* @<you>` to .github/CODEOWNERS",
    );
    expect(plain.join("\n")).toContain(
      "funding-links: could not infer the GitHub owner — pass --github-owner <you> to add `github: [<you>]` to .github/FUNDING.yml",
    );
    expect(plain.join("\n")).toContain(
      "report-contacts: could not infer the GitHub owner — pass --github-owner <you> (and --coc-email / --security-email) to replace the placeholder contacts in CODE_OF_CONDUCT.md and SECURITY.md",
    );
    expect((await readPkg(dir)).repository).toBeUndefined();
    expect(await readFile(join(dir, "README.md"), "utf8")).toBe(readme);
    process.exitCode = undefined;

    // The documented path: links and the owner-bound badges in one go.
    const fixLogs = quiet();
    await doctorCommand(dir, { fix: true, githubOwner: "example" });
    const fixOut = fixLogs.join("\n");
    expect(fixOut).toContain("Added to package.json: repository, bugs, homepage");
    expect(fixOut).toContain("README.md badge block updated");
    expect(fixOut).toContain("Added `* @example` to .github/CODEOWNERS (it had no rules)");
    expect(await readFile(join(dir, ".github/CODEOWNERS"), "utf8")).toBe(codeownersText({ githubOwner: "example" }));
    expect(fixOut).toContain("Added `github: [example]` to .github/FUNDING.yml (it listed no platforms)");
    expect(await readFile(join(dir, ".github/FUNDING.yml"), "utf8")).toBe(fundingYmlText({ githubOwner: "example" }));
    expect(fixOut).toContain("Replaced the placeholder contact in CODE_OF_CONDUCT.md with @example");
    expect(fixOut).toContain(
      "Replaced the placeholder contact in SECURITY.md with GitHub Security Advisories for example",
    );
    expect(await readFile(join(dir, "CODE_OF_CONDUCT.md"), "utf8")).toBe(
      codeOfConductText({ name: "no-owner-app", cocEmail: "", githubOwner: "example" }),
    );
    expect(await readFile(join(dir, "SECURITY.md"), "utf8")).toBe(
      securityMdText({ name: "no-owner-app", githubOwner: "example" }),
    );
    const after = await readPkg(dir);
    expect(after.repository).toEqual({ type: "git", url: "git+https://github.com/example/no-owner-app.git" });
    expect(after.bugs).toEqual({ url: "https://github.com/example/no-owner-app/issues" });
    expect(after.homepage).toBe("https://github.com/example/no-owner-app#readme");
    expect(after.name).toBe("no-owner-app");
    const fixedReadme = await readFile(join(dir, "README.md"), "utf8");
    expect(fixedReadme).toContain("https://github.com/example/no-owner-app/actions/workflows/ci.yml/badge.svg");
    expect(fixedReadme).toContain("https://github.com/example/no-owner-app/actions/workflows/codeql.yml/badge.svg");
    expect(fixedReadme).toContain("https://scorecard.dev/viewer/?uri=github.com/example/no-owner-app");
    // Only the managed block changed.
    expect(fixedReadme.slice(fixedReadme.indexOf(BADGES_END))).toBe(readme.slice(readme.indexOf(BADGES_END)));

    process.exitCode = undefined;
    quiet();
    const report = await doctorCommand(dir, { strict: true });
    expect(report.results.filter((r) => !r.ok).map((r) => [r.id, r.detail])).toEqual([]);
    expect(report.passed).toBe(report.total);
    expect(process.exitCode).toBeUndefined();
  });

  it("prints the hint in --dry-run too", async () => {
    const dir = join(await tempDir(), "dry-no-owner");
    const logs = quiet();
    await initCommand(dir, { name: "dry-no-owner", dryRun: true });
    expect(logs.join("\n")).toContain(ADD_LINKS_COMMAND);
  });
});

describe("ossready init infers the GitHub owner", () => {
  it("from the target directory's origin remote (https)", async () => {
    const dir = await tempDir();
    await put(dir, ".git/config", remote("https://github.com/remote-owner/thing.git"));
    const logs = quiet();
    await initCommand(dir, { name: "thing", force: true });
    const pkg = await readPkg(dir);
    expect(pkg.homepage).toBe("https://github.com/remote-owner/thing#readme");
    const out = logs.join("\n");
    expect(out).toContain("GitHub owner: remote-owner (inferred from the origin git remote");
    expect(out).not.toContain(ADD_LINKS_COMMAND);
    expect(await readFile(join(dir, "README.md"), "utf8")).toContain(
      "https://github.com/remote-owner/thing/actions/workflows/ci.yml/badge.svg",
    );

    quiet();
    const report = await doctorCommand(dir, { strict: true });
    expect(report.results.filter((r) => !r.ok).map((r) => r.id)).toEqual([]);
  });

  it("from the parent directory's origin remote (ssh)", async () => {
    const parent = await tempDir();
    await put(parent, ".git/config", remote("git@github.com:parent-owner/mono.git"));
    const dir = join(parent, "child-lib");
    const logs = quiet();
    await initCommand(dir, { name: "child-lib" });
    expect((await readPkg(dir)).bugs).toEqual({ url: "https://github.com/parent-owner/child-lib/issues" });
    expect(logs.join("\n")).toContain("inferred from the parent directory's origin git remote");
  });

  it("from git config github.user when there is no GitHub remote", async () => {
    await isolateGitConfig("[github]\n\tuser = cfg-user\n");
    const parent = await tempDir();
    await put(parent, ".git/config", remote("https://gitlab.com/someone/elsewhere.git"));
    const dir = join(parent, "cfg-app");
    const logs = quiet();
    await initCommand(dir, { name: "cfg-app" });
    expect((await readPkg(dir)).homepage).toBe("https://github.com/cfg-user/cfg-app#readme");
    expect(logs.join("\n")).toContain("inferred from git config github.user");
  });

  it("never overrides an explicit --github-owner", async () => {
    const dir = await tempDir();
    await put(dir, ".git/config", remote("https://github.com/remote-owner/thing.git"));
    const logs = quiet();
    await initCommand(dir, { name: "thing", force: true, githubOwner: "flag-owner" });
    expect((await readPkg(dir)).homepage).toBe("https://github.com/flag-owner/thing#readme");
    expect(logs.join("\n")).not.toContain("inferred from");
  });

  it("offers the inferred owner as the prompt default", async () => {
    const parent = await tempDir();
    await put(parent, ".git/config", remote("git@github.com:prompt-owner/repo.git"));
    const defaults = await inferPromptDefaults(join(parent, "new-thing"), {});
    expect(defaults.githubOwner).toBe("prompt-owner");

    const empty = await inferPromptDefaults(join(await tempDir(), "nothing"), {});
    expect(empty.githubOwner).toBeUndefined();
  });
});

describe("inferGithubOwnerFromGit (shared by init and doctor --fix)", () => {
  it("reads the enclosing repository's remote at any depth before github.user", async () => {
    await isolateGitConfig("[github]\n\tuser = cfg-user\n");
    const parent = await tempDir();
    await put(parent, ".git/config", remote("https://github.com/parent-owner/x.git"));
    const child = join(parent, "child");
    await mkdir(child);

    const parentOwner = {
      owner: "parent-owner",
      source: "the parent directory's origin git remote",
    };
    expect(await inferGithubOwnerFromGit(child)).toEqual(parentOwner);
    expect(await inferGithubOwnerFromGit(child, { parent: true })).toEqual(parentOwner);
    expect(await inferGithubOwnerFromGit(join(child, "grandchild"), { parent: true })).toEqual({
      owner: "parent-owner",
      source: "the enclosing repository's origin git remote",
    });
    expect(await inferGithubOwnerFromGit(join(child, "grandchild"), { parent: true, gitConfig: true })).toEqual({
      owner: "parent-owner",
      source: "the enclosing repository's origin git remote",
    });
    const outside = await tempDir();
    expect(await inferGithubOwnerFromGit(outside)).toBeUndefined();
    expect(await inferGithubOwnerFromGit(outside, { gitConfig: true })).toEqual({
      owner: "cfg-user",
      source: "git config github.user",
    });

    // The target's own remote wins over the parent's.
    await put(child, ".git/config", remote("git@github.com:child-owner/y.git"));
    expect((await inferGithubOwnerFromGit(child, { parent: true, gitConfig: true }))?.owner).toBe("child-owner");
  });

  it("keeps doctor --fix on the repo's own remote (no github.user fallback)", async () => {
    await isolateGitConfig("[github]\n\tuser = cfg-user\n");
    const dir = await tempDir();
    expect((await inferScaffoldOptions(dir)).options.githubOwner).toBeUndefined();
    await put(dir, ".git/config", remote("git@github.com:remote-owner/x.git"));
    expect((await inferScaffoldOptions(dir)).options.githubOwner).toBe("remote-owner");
  });
});
