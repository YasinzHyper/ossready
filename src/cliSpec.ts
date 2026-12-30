/**
 * Every `ossready` command and option, in `--help` order. src/program.ts registers
 * them with cac from this list, and `npm run docs:gen` renders
 * docs/commands.md from it, so `--help` and the docs come from one source.
 */

export interface OptionSpec {
  /** cac option syntax, e.g. `--name <name>` or `-y, --yes` */
  flags: string;
  description: string;
  /** cac default (boolean flags only) */
  default?: boolean;
}

export type CommandName = "init" | "doctor" | "sync" | "badges" | "config" | "completion";

export interface CommandSpec {
  name: CommandName;
  /** cac command syntax, e.g. `init [directory]` */
  usage: string;
  description: string;
  options: readonly OptionSpec[];
  /** Short shell examples for docs/commands.md */
  examples: readonly string[];
  /** Extra Markdown paragraph for docs/commands.md */
  note?: string;
}

export const COMMANDS: readonly CommandSpec[] = [
  {
    name: "init",
    usage: "init [directory]",
    description: "Scaffold a production-ready GitHub repo",
    // No cac defaults for --license / --package-manager / --coc-email: an omitted flag
    // must stay `undefined` so the interactive prompt knows to ask. initCommand applies
    // the same defaults (mit / npm / owner link or conduct@example.com) when nothing is given.
    options: [
      { flags: "--name <name>", description: "Project / package name" },
      { flags: "--description <text>", description: "Short project description" },
      { flags: "--author <name>", description: "Copyright holder for LICENSE, CITATION.cff authors and package.json author" },
      { flags: "--license <license>", description: "License: mit | apache-2.0 (default: mit)" },
      { flags: "--package-manager <pm>", description: "Package manager: npm | pnpm | yarn | bun (default: npm)" },
      { flags: "--coc-email <email>", description: "Code of Conduct contact email (default: a link to the --github-owner profile, else conduct@example.com)" },
      { flags: "--security-email <email>", description: "Private security contact email for SECURITY.md" },
      {
        flags: "--github-owner <owner>",
        description:
          "GitHub username or org for README badges, URLs, CODEOWNERS, FUNDING.yml, CITATION.cff, SUPPORT.md, and SECURITY.md",
      },
      {
        flags: "-y, --yes",
        description: "Skip interactive prompts and use defaults for omitted options",
        default: false,
      },
      { flags: "--force", description: "Overwrite existing files", default: false },
      { flags: "--dry-run", description: "Preview planned files and check the target without writing", default: false },
      {
        flags: "--git",
        description:
          "Run git init (default branch main) after writing; skipped when already inside a git repository",
        default: false,
      },
    ],
    examples: [
      "ossready init my-lib",
      "ossready init my-lib --yes --license apache-2.0 --package-manager pnpm --github-owner octo",
      "ossready init my-lib --yes --security-email security@example.com",
      "ossready init . --dry-run",
      "ossready init my-lib --yes --git",
    ],
  },
  {
    name: "doctor",
    usage: "doctor [directory]",
    description: "Audit an existing repo for missing OSS-readiness files",
    options: [
      { flags: "--json", description: "Print the report as JSON", default: false },
      {
        flags: "--markdown",
        description: "Print the report as Markdown (for GitHub job summaries and PR comments)",
        default: false,
      },
      {
        flags: "--sarif",
        description: "Print the report as SARIF 2.1.0 (upload to GitHub code scanning)",
        default: false,
      },
      {
        flags: "--annotations",
        description:
          "Print GitHub Actions ::error / ::warning annotations for failing checks, then the plain report",
        default: false,
      },
      {
        flags: "--strict",
        description:
          'Also fail (exit 1) when recommended checks are missing (or set "strict": true in .ossreadyrc)',
        default: false,
      },
      {
        flags: "--fix",
        description: "Write missing files from ossready's templates (never overwrites)",
        default: false,
      },
      { flags: "--dry-run", description: "With --fix: list files that would be written", default: false },
      {
        flags: "--github-owner <owner>",
        description:
          "GitHub owner for --fix and the readme-badges check (default: from package.json or git remote)",
      },
      { flags: "--author <name>", description: "With --fix: copyright holder (default: package.json author)" },
      {
        flags: "--license <license>",
        description: "With --fix: mit | apache-2.0 (default: package.json license)",
      },
      { flags: "--coc-email <email>", description: "With --fix: Code of Conduct contact email" },
      {
        flags: "--security-email <email>",
        description: "With --fix: private security contact email for SECURITY.md",
      },
      {
        flags: "--list",
        description:
          "List every check (id, level, description, --fix support) without auditing; add --json for JSON",
        default: false,
      },
      {
        flags: "--check <id>",
        description:
          "Only run these checks (id from --list; repeat the flag or pass a comma-separated list)",
      },
      {
        flags: "--skip <id>",
        description:
          "Skip these checks (id from --list; repeat the flag or pass a comma-separated list)",
      },
      {
        flags: "--config <path>",
        description:
          "Read doctor check/skip from this JSON file instead of discovering .ossreadyrc / package.json",
      },
      {
        flags: "--ignore-config",
        description: "Ignore project config (.ossreadyrc / package.json#ossready); --config still wins",
        default: false,
      },
    ],
    examples: [
      "ossready doctor .",
      "ossready doctor . --strict --json",
      'ossready doctor . --markdown >> "$GITHUB_STEP_SUMMARY"',
      "ossready doctor . --sarif > ossready.sarif",
      "ossready doctor . --strict --annotations",
      "ossready doctor . --fix --dry-run",
      "ossready doctor . --fix --github-owner octo",
      "ossready doctor --list",
      "ossready doctor . --check readme --check license",
      "ossready doctor . --strict --skip funding --skip citation",
      "ossready doctor . --check pkg-links,readme-badges --json",
      "ossready doctor . --strict --ignore-config",
      "ossready doctor . --config ./team-ossready.json",
    ],
    note: "Every check is described in [checks.md](checks.md), and `ossready doctor --list` prints the same catalogue. `--check` / `--skip` take check ids from that catalogue (repeatable or comma-separated); the same filters (and `\"strict\": true` for a persistent `--strict`) can live in `.ossreadyrc` / `.ossready.json` or `package.json#ossready` (see [configuration.md](configuration.md) and [examples.md](examples.md)). Copy-paste CI snippets for `--markdown` (job summary and sticky PR comment) `--sarif` (GitHub code scanning alerts) and `--annotations` (inline workflow annotations) are also in [examples.md](examples.md).",
  },
  {
    name: "sync",
    usage: "sync [directory]",
    description:
      "Update ossready-managed workflows, Dependabot and Issue Forms to the current templates (dry run unless --write)",
    options: [
      {
        flags: "--write",
        description: "Apply the changes (default: dry run with a diff per file; exits 1 when changes are pending)",
        default: false,
      },
      { flags: "--add-missing", description: "Also create managed files that don't exist yet", default: false },
      { flags: "--force", description: "Also overwrite files without the ossready marker line", default: false },
      { flags: "--quiet", description: "One summary line per file instead of diffs", default: false },
      { flags: "--json", description: "Print the result as JSON", default: false },
      {
        flags: "--github-owner <owner>",
        description: "GitHub owner for owner-bound files (default: package.json links or the origin remote)",
      },
      {
        flags: "--package-manager <pm>",
        description: "npm | pnpm | yarn | bun (default: from lockfiles or package.json packageManager)",
      },
    ],
    examples: [
      "ossready sync .",
      "ossready sync . --quiet",
      "ossready sync . --write",
      "ossready sync . --write --add-missing",
      "ossready sync . --json",
    ],
  },
  {
    name: "badges",
    usage: "badges [directory]",
    description: "Print README badges (CI, npm, license, Scorecard, CodeQL) for a repo",
    options: [
      {
        flags: "--write",
        description: "Insert or update the badge block in README.md between ossready markers",
        default: false,
      },
      { flags: "--dry-run", description: "With --write: show what would change without writing", default: false },
      { flags: "--json", description: "Print the badges as JSON", default: false },
      {
        flags: "--github-owner <owner>",
        description: "GitHub owner (default: package.json links, git remotes, or git config github.user)",
      },
      {
        flags: "--repo <repo>",
        description: "Repository name or <owner>/<name> (default: from package.json links or the origin remote)",
      },
    ],
    examples: [
      "ossready badges .",
      "ossready badges . --write --dry-run",
      "ossready badges . --write --github-owner octo",
      "ossready badges . --json",
    ],
  },
  {
    name: "config",
    usage: "config [directory]",
    description: "Show the discovered project config, or write a starter .ossreadyrc",
    options: [
      { flags: "--json", description: "Print the result as JSON", default: false },
      {
        flags: "--init",
        description: "Write a starter .ossreadyrc (same as ossready init scaffolds)",
        default: false,
      },
      {
        flags: "--force",
        description: "With --init: write .ossreadyrc even when a config already exists (does not wipe package.json#ossready)",
        default: false,
      },
      {
        flags: "--config <path>",
        description: "Show (and validate) this JSON file instead of discovering .ossreadyrc / package.json, like doctor --config",
      },
    ],
    examples: [
      "ossready config .",
      "ossready config . --json",
      "ossready config . --init",
      "ossready config . --init --force",
      "ossready config . --config ./team-ossready.json",
    ],
    note: "Reuses the same discovery as `ossready doctor` (see [configuration.md](configuration.md)). `--init` writes the starter `.ossreadyrc` with `$schema`; refuse if an rc file or `package.json#ossready` already exists unless `--force` (which only writes `.ossreadyrc`, leaving `package.json#ossready` alone — `.ossreadyrc` wins discovery order). `--config <path>` loads one file with the same rules as `doctor --config` (a `package.json` path reads its `\"ossready\"` key), so a missing file, invalid JSON, or an unknown key exits 1 — handy as a CI check before `doctor` uses that file.",
  },
  {
    name: "completion",
    usage: "completion [shell]",
    description: "Print a shell completion script (bash, zsh or fish) for ossready's commands, options and check ids",
    options: [],
    examples: [
      'echo \'source <(ossready completion bash)\' >> ~/.bashrc',
      "mkdir -p ~/.zfunc && ossready completion zsh > ~/.zfunc/_ossready",
      "ossready completion fish > ~/.config/fish/completions/ossready.fish",
    ],
    note: "With no argument the shell is taken from `$SHELL`. For zsh, put `fpath=(~/.zfunc $fpath)` before `compinit` in `~/.zshrc`. The script is generated from the same command list as `--help` and this page, so it completes every command and option, the values of `--license` and `--package-manager`, `doctor --check` / `--skip` check ids (including comma-separated lists), file paths for `--config`, and directories for the `[directory]` argument. Re-run it after upgrading ossready to pick up new commands and checks.",
  },
];

/** The spec for one command; throws for an unknown name. */
export function commandSpec(name: CommandName): CommandSpec {
  const spec = COMMANDS.find((c) => c.name === name);
  if (!spec) throw new Error(`Unknown command "${name}"`);
  return spec;
}
