import { execFile } from "node:child_process";
import { lstat, readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

/**
 * GitHub owner inference shared by `ossready init` (and its prompt defaults) and
 * `ossready doctor --fix`.
 */

/**
 * Light GitHub login/org check: letters, digits and hyphens, 1–39 characters,
 * starting with a letter or digit. GitHub no longer lets new accounts end with
 * a hyphen or use `--`, but older accounts keep such names (`Qix-`, a chalk and
 * debug maintainer), so those are accepted rather than reported as invalid.
 */
export const GITHUB_OWNER_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;

/**
 * The GitHub repository name for a package name: the name without its npm
 * scope (`@octo/my-lib` → `my-lib`), since GitHub repo names can't contain `@`
 * or `/`. `doctor --fix` and `sync` fall back to the same name when package.json
 * has no GitHub links, so scaffolded URLs and later re-renders agree.
 */
export function githubRepoName(packageName: string): string {
  const name = packageName.trim();
  const slash = name.indexOf("/");
  return (name.startsWith("@") && slash !== -1 ? name.slice(slash + 1) : name) || name;
}

/** Extract the owner from a GitHub URL (https, git+https, ssh, or `github:owner/repo`). */
export function githubOwnerFromUrl(url: string): string | undefined {
  const m =
    url.match(/github\.com[/:]([A-Za-z0-9-]+)\/[^/\s]+/i) ?? url.match(/^github:([A-Za-z0-9-]+)\//i);
  const owner = m?.[1];
  return owner && GITHUB_OWNER_RE.test(owner) ? owner : undefined;
}

/** Owner and repo of a GitHub URL (https, git+https, ssh, or `github:owner/repo`), without `.git`. */
export function githubRepoFromUrl(url: string): { owner: string; repo: string } | undefined {
  const m =
    url.match(/github\.com[/:]([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:[/#?].*)?$/i) ??
    url.match(/^github:([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?$/i);
  const owner = m?.[1];
  const repo = m?.[2];
  return owner && repo && GITHUB_OWNER_RE.test(owner) ? { owner, repo } : undefined;
}

interface GitConfigLocation {
  /** The directory that contains the nearest .git */
  root: string;
  config?: string;
}

async function readGitConfigAt(root: string): Promise<GitConfigLocation | undefined> {
  const dotGit = join(root, ".git");
  let info;
  try {
    info = await lstat(dotGit);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    return { root };
  }
  if (info.isSymbolicLink()) {
    try {
      info = await stat(dotGit);
    } catch {
      return { root };
    }
  }
  try {
    let gitDir = dotGit;
    if (info.isFile()) {
      // Linked worktrees, submodules and --separate-git-dir checkouts use a .git file.
      const pointer = await readFile(dotGit, "utf8");
      const match = pointer.match(/^gitdir: ([^\r\n]+)(?:\r?\n|$)/);
      if (!match?.[1]) return { root };
      gitDir = resolve(root, match[1]);
    } else if (!info.isDirectory()) {
      return { root };
    }

    // A linked worktree keeps shared settings, including remotes, in the common directory.
    let commonDir = gitDir;
    try {
      const common = (await readFile(join(gitDir, "commondir"), "utf8")).replace(/\r?\n$/, "");
      if (common) commonDir = resolve(gitDir, common);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") return { root };
    }
    return { root, config: await readFile(join(commonDir, "config"), "utf8") };
  } catch {
    return { root };
  }
}

/**
 * Find the nearest Git repository containing `dir`. Stop at the first .git,
 * even when it has no remotes, so a nested repository never inherits the
 * remotes of an outer one.
 */
async function findGitConfig(
  dir: string,
  options: { ancestors?: boolean } = {},
): Promise<GitConfigLocation | undefined> {
  let current = resolve(dir);
  while (true) {
    const found = await readGitConfigAt(current);
    if (found) return found;
    if (options.ancestors === false) return undefined;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/**
 * Every remote URL in the Git config of the nearest repository containing
 * `root`, in file order (`origin`, `upstream`, ...). Follows the .git file of
 * linked worktrees and submodules. Empty when there is no repository.
 */
export async function gitRemoteUrls(
  root: string,
  options: { ancestors?: boolean } = {},
): Promise<{ name: string; url: string }[]> {
  const config = (await findGitConfig(root, options))?.config;
  if (config === undefined) return [];
  const remotes: { name: string; url: string }[] = [];
  for (const section of config.split(/^\s*\[/m)) {
    const name = section.match(/^remote\s+"([^"]+)"\s*\]/)?.[1];
    const url = section.match(/^\s*url\s*=\s*(.+)$/m)?.[1]?.trim();
    if (name && url) remotes.push({ name, url });
  }
  return remotes;
}

function originFromConfig(config: string | undefined): string | undefined {
  if (config === undefined) return undefined;
  const section = config.split(/^\[/m).find((s) => s.startsWith('remote "origin"'));
  return section?.match(/^\s*url\s*=\s*(.+)$/m)?.[1]?.trim() || undefined;
}

/** URL of the `origin` remote of the nearest repository containing `root`, if any. */
export async function gitRemoteUrl(root: string): Promise<string | undefined> {
  return originFromConfig((await findGitConfig(root))?.config);
}

/** `git config --global github.user`, when git is installed and the value is a valid owner. */
export function githubUserFromGitConfig(): Promise<string | undefined> {
  return new Promise((resolvePromise) => {
    try {
      execFile(
        "git",
        ["config", "--global", "--get", "github.user"],
        { timeout: 3000, windowsHide: true },
        (err, stdout) => {
          if (err) {
            resolvePromise(undefined);
            return;
          }
          const user = String(stdout).trim();
          resolvePromise(GITHUB_OWNER_RE.test(user) ? user : undefined);
        },
      );
    } catch {
      resolvePromise(undefined);
    }
  });
}

export interface InferredGithubOwner {
  owner: string;
  /** Human-readable origin of the value, e.g. "the origin git remote" */
  source: string;
}

export interface InferGithubOwnerOptions {
  /** Retained for compatibility; every command now reads the enclosing Git repository */
  parent?: boolean;
  /** Fall back to `git config --global github.user` */
  gitConfig?: boolean;
}

/**
 * Infer a GitHub owner from git: the `origin` remote (github.com
 * https or ssh URLs) of the directory's repository or an enclosing repository,
 * then optionally `github.user`.
 */
export async function inferGithubOwnerFromGit(
  dir: string,
  options: InferGithubOwnerOptions = {},
): Promise<InferredGithubOwner | undefined> {
  const found = await findGitConfig(dir);
  const url = originFromConfig(found?.config);
  const owner = url ? githubOwnerFromUrl(url) : undefined;
  if (found && owner) {
    const target = resolve(dir);
    const source =
      found.root === target
        ? "the origin git remote"
        : found.root === dirname(target)
          ? "the parent directory's origin git remote"
          : "the enclosing repository's origin git remote";
    return { owner, source };
  }

  if (options.gitConfig) {
    const user = await githubUserFromGitConfig();
    if (user) return { owner: user, source: "git config github.user" };
  }
  return undefined;
}

/** The exact command that adds package.json links to a scaffold made without an owner. */
export const ADD_LINKS_COMMAND = "ossready doctor --fix --github-owner <you>";
