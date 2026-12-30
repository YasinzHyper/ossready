import { basename, dirname, resolve } from "node:path";
import {
  buildScaffoldFiles,
  type ScaffoldOptions,
} from "../templates/index.js";
import { PACKAGE_MANAGERS, pmInstall, pmRun } from "../templates/types.js";
import { assertValidEmail, normalizeOptionalEmail } from "../utils/email.js";
import { npmNameProblem, suggestNpmName } from "../utils/npmName.js";
import {
  ensureDir,
  pathExists,
  writeFileSafe,
} from "../utils/fs.js";
import { checkInitDirectory, checkInitFiles } from "../utils/initTarget.js";
import {
  ADD_LINKS_COMMAND,
  GITHUB_OWNER_RE,
  inferGithubOwnerFromGit,
} from "../utils/github.js";
import { DEFAULT_GIT_BRANCH, gitWorkTreeRoot, initGitRepo, type GitInitResult } from "../utils/git.js";

export interface InitFlags {
  name?: string;
  description?: string;
  author?: string;
  license?: string;
  packageManager?: string;
  force?: boolean;
  dryRun?: boolean;
  /** Contact email for scaffolded CODE_OF_CONDUCT.md */
  cocEmail?: string;
  /** Optional private security contact email for scaffolded SECURITY.md */
  securityEmail?: string;
  /** GitHub username or org for real URLs in scaffolded files */
  githubOwner?: string;
  /** Run `git init` (default branch `main`) after writing, unless already inside a git work tree */
  git?: boolean;
}

const VALID_LICENSES = new Set(["mit", "apache-2.0"]);
const VALID_PMS = new Set<string>(PACKAGE_MANAGERS);
export const DEFAULT_COC_EMAIL = "conduct@example.com";
export const DEFAULT_DESCRIPTION =
  "A production-ready TypeScript project scaffolded with ossready.";
/** npm package name check shared by `--name` and the interactive prompt. */
export function isValidProjectName(name: string): boolean {
  return npmNameProblem(name) === undefined;
}

/** "Invalid project name" error text: npm's reason plus a `--name` suggestion when one exists. */
export function invalidProjectNameMessage(name: string, fromDirectory = false): string {
  const problem = npmNameProblem(name) ?? "it is not a valid npm package name";
  const suggestion = suggestNpmName(name);
  const source = fromDirectory ? " (from the directory name)" : "";
  const hint = suggestion
    ? `Pass --name ${suggestion} (or another valid npm package name).`
    : "Pass --name <name> with a valid npm package name.";
  return `Invalid project name "${name}"${source}: npm would reject it because ${problem}. ${hint}`;
}

/** GitHub username / org check shared by `--github-owner` and the interactive prompt. */
export function isValidGithubOwner(owner: string): boolean {
  return GITHUB_OWNER_RE.test(owner);
}

export async function initCommand(
  directory: string,
  flags: InitFlags,
): Promise<void> {
  const targetDir = resolve(process.cwd(), directory);
  const force = Boolean(flags.force);
  const dryRun = Boolean(flags.dryRun);

  const licenseRaw = (flags.license ?? "mit").toLowerCase();
  if (!VALID_LICENSES.has(licenseRaw)) {
    throw new Error(
      `Invalid --license "${flags.license}". Use: mit | apache-2.0`,
    );
  }

  const pmRaw = (flags.packageManager ?? "npm").toLowerCase();
  if (!VALID_PMS.has(pmRaw)) {
    throw new Error(
      `Invalid --package-manager "${flags.packageManager}". Use: ${PACKAGE_MANAGERS.join(" | ")}`,
    );
  }

  const name =
    flags.name?.trim() ||
    (directory === "." ? basename(targetDir) : basename(targetDir));

  if (!isValidProjectName(name)) {
    throw new Error(invalidProjectNameMessage(name, !flags.name?.trim()));
  }

  const description = flags.description?.trim() || DEFAULT_DESCRIPTION;

  let githubOwner: string | undefined;
  let ownerSource: string | undefined;
  if (flags.githubOwner !== undefined) {
    const trimmed = flags.githubOwner.trim();
    if (!trimmed || !isValidGithubOwner(trimmed)) {
      throw new Error(
        `Invalid --github-owner "${flags.githubOwner}". Use a GitHub username or org (letters, digits, hyphen; 1–39 characters).`,
      );
    }
    githubOwner = trimmed;
  } else {
    // Same inference as `doctor --fix` (origin remote of the nearest repository),
    // plus `git config github.user`, since a new project has no remote yet.
    const inferred = await inferGithubOwnerFromGit(targetDir, { parent: true, gitConfig: true });
    if (inferred) {
      githubOwner = inferred.owner;
      ownerSource = inferred.source;
    }
  }

  const ownerNote = ownerSource
    ? `  GitHub owner: ${githubOwner} (inferred from ${ownerSource}; pass --github-owner to override)\n`
    : "";

  // Read-only checks for both modes; the directory is created only after every
  // option and scaffold path has been validated.
  await checkInitDirectory(targetDir, force);

  const author = flags.author?.trim();
  let copyrightHolder = name === "." ? "Copyright holders" : name;
  // Prefer human-readable copyright when scaffolding into `.` without --name
  if (!flags.name && directory === ".") {
    copyrightHolder = "Copyright holders";
  }
  if (author) {
    copyrightHolder = author;
  }

  // Without --coc-email, the Code of Conduct links the owner's GitHub profile
  // (like `doctor --fix`); only an owner-less scaffold keeps the placeholder
  // address, which `ossready doctor` flags (report-contacts) until it is replaced.
  const cocEmailFlag = flags.cocEmail?.trim();
  const cocEmail = cocEmailFlag
    ? assertValidEmail(cocEmailFlag, "--coc-email")
    : githubOwner
      ? ""
      : DEFAULT_COC_EMAIL;
  const securityEmail = normalizeOptionalEmail(flags.securityEmail, "--security-email");

  const opts: ScaffoldOptions = {
    name,
    description,
    license: licenseRaw as "mit" | "apache-2.0",
    packageManager: pmRaw as ScaffoldOptions["packageManager"],
    year: new Date().getFullYear(),
    copyrightHolder,
    cocEmail,
    securityEmail,
    githubOwner,
    author: author || undefined,
  };

  const files = buildScaffoldFiles(opts);
  const existingFiles = await checkInitFiles(targetDir, files);

  const noOwnerNote = githubOwner
    ? ""
    : `
No GitHub owner was given or found (--github-owner, the origin git remote, or
\`git config github.user\`), so package.json has no "repository", "bugs" or
"homepage" links yet, .github/CODEOWNERS has no rule, and CODE_OF_CONDUCT.md and
SECURITY.md point reporters at placeholder contacts (\`ossready doctor --strict\`
flags pkg-links, codeowners-rules and report-contacts). README.md has the npm and
license badges, without CI, CodeQL or Scorecard.
Fill all of these in later, from the project folder, with:
  ${ADD_LINKS_COMMAND}
`;

  if (dryRun) {
    console.log(`\n✔ Dry run for "${name}" → ${targetDir}\n`);
    if (ownerNote) console.log(ownerNote);
    const toOverwrite = force ? files.filter((file) => existingFiles.has(file.path)) : [];
    const toWrite = files.filter((file) => !toOverwrite.includes(file));
    if (toWrite.length > 0 || toOverwrite.length === 0) {
      console.log(`  Would write (${toWrite.length}):`);
      for (const file of toWrite) {
        console.log(`    + ${file.path}`);
      }
    }
    if (toOverwrite.length > 0) {
      console.log(`  Would overwrite (${toOverwrite.length}):`);
      for (const file of toOverwrite) {
        console.log(`    ~ ${file.path}`);
      }
    }
    if (flags.git) {
      const root = await gitWorkTreeRoot(await nearestExistingDir(targetDir));
      console.log(
        root
          ? `\n  Would skip git init: already inside the git repository at ${root}`
          : `\n  Would run: git init --initial-branch=${DEFAULT_GIT_BRANCH}`,
      );
    }
    console.log("\nNo files were written. Re-run without --dry-run to scaffold.\n");
    if (noOwnerNote) console.log(noOwnerNote);
    return;
  }

  await ensureDir(targetDir);

  const created: string[] = [];
  const overwritten: string[] = [];
  const skipped: string[] = [];

  for (const file of files) {
    const fullPath = resolve(targetDir, file.path);
    const result = await writeFileSafe(fullPath, file.content, force);
    if (result === "created") created.push(file.path);
    else if (result === "overwritten") overwritten.push(file.path);
    else skipped.push(file.path);
  }

  console.log(`\n✔ Scaffolded "${name}" in ${targetDir}\n`);
  if (ownerNote) console.log(ownerNote);
  if (created.length) {
    console.log(`  Created (${created.length}):`);
    for (const f of created) console.log(`    + ${f}`);
  }
  if (overwritten.length) {
    console.log(`  Overwritten (${overwritten.length}):`);
    for (const f of overwritten) console.log(`    ~ ${f}`);
  }
  if (skipped.length) {
    console.log(`  Skipped (${skipped.length}, already exist — use --force):`);
    for (const f of skipped) console.log(`    · ${f}`);
  }

  let git: GitInitResult | undefined;
  if (flags.git) {
    try {
      git = await initGitRepo(targetDir);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(
        `The scaffold was written to ${targetDir}, but --git could not create a repository: ${reason}. ` +
          `Run \`git init --initial-branch=${DEFAULT_GIT_BRANCH}\` there yourself.`,
      );
    }
    console.log(
      git.status === "initialized"
        ? `\n  Initialized a git repository (branch ${git.branch})`
        : `\n  Skipped git init: already inside the git repository at ${git.root}`,
    );
  }

  // Yarn scaffolds pin modern Yarn in package.json; Corepack provides it.
  const corepackStep = opts.packageManager === "yarn" ? "\n  corepack enable" : "";

  // First commit after install, so the lockfile is part of it.
  const commitSteps =
    git?.status === "initialized"
      ? '\n  git add -A\n  git commit -m "chore: scaffold with ossready"'
      : "";

  console.log(`
Next steps:
  cd ${directory === "." ? "." : directory}${corepackStep}
  ${pmInstall(opts.packageManager)}
  ${pmRun(opts.packageManager, "build")}${commitSteps}
${noOwnerNote}`);
}

/** `dir`, or its closest ancestor that exists (for probing git before `dir` is created). */
async function nearestExistingDir(dir: string): Promise<string> {
  let current = dir;
  while (!(await pathExists(current))) {
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return current;
}
