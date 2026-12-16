/**
 * CODEOWNERS rules as GitHub reads them, for the `codeowners-rules` doctor
 * check. GitHub silently skips lines it cannot use (they only show up as
 * errors on the file's page on github.com), so a CODEOWNERS file can exist and
 * still request nobody's review. Pure: no I/O.
 *
 * Syntax: https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners#codeowners-syntax
 */

/** Where GitHub looks for CODEOWNERS, in the order it searches: the first one found wins. */
export const CODEOWNERS_DIRS: readonly string[] = [".github", "", "docs"];

/** One line GitHub cannot apply as written. */
export interface CodeownersProblem {
  /** 1-based line number */
  line: number;
  kind: "invalid-owner" | "placeholder-owner" | "unsupported-pattern" | "missing-pattern";
  /** The owner or pattern at fault, as written */
  value: string;
  /** Why GitHub cannot use it, in a few words */
  reason: string;
}

export interface CodeownersAnalysis {
  /** Rules (path pattern lines), comments and blanks excluded */
  rules: number;
  /** Rules that assign at least one owner GitHub accepts */
  ownedRules: number;
  problems: CodeownersProblem[];
}

/** `@user`: letters, digits and hyphens, up to 39 characters (older accounts may end with `-`). */
const USER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
/** `@org/team-slug` */
const TEAM_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Template placeholders that parse as owners but are nobody's account. */
const PLACEHOLDERS = new Set([
  "username",
  "user-name",
  "github-username",
  "githubusername",
  "org/team",
  "org/team-name",
  "organization/team",
  "organization/team-name",
]);

/** Why a CODEOWNERS owner token is unusable, or undefined when GitHub accepts its form. */
export function ownerProblem(token: string): Pick<CodeownersProblem, "kind" | "reason"> | undefined {
  if (token.startsWith("@")) {
    const name = token.slice(1);
    const lower = name.toLowerCase();
    if (PLACEHOLDERS.has(lower) || /^your|\/your/.test(lower)) {
      return { kind: "placeholder-owner", reason: "is a template placeholder, not a GitHub account" };
    }
    if (USER_RE.test(name) || TEAM_RE.test(name)) return undefined;
    return {
      kind: "invalid-owner",
      reason: name.includes("/")
        ? "is not a valid @org/team-name"
        : "is not a valid GitHub username (letters, digits and hyphens only)",
    };
  }
  if (EMAIL_RE.test(token)) return undefined;
  return { kind: "invalid-owner", reason: "is not an @user, @org/team or email address" };
}

/** Why a path pattern uses gitignore syntax CODEOWNERS does not support, or undefined. */
export function patternProblem(pattern: string): string | undefined {
  if (pattern.startsWith("!")) return "uses `!` negation, which CODEOWNERS does not support";
  if (pattern.startsWith("\\#")) return "escapes `#` with `\\`, which CODEOWNERS does not support";
  if (/[[\]]/.test(pattern)) return "uses a `[ ]` character range, which CODEOWNERS does not support";
  return undefined;
}

/** Strip a trailing ` # comment` (a `#` after whitespace); a `#` inside a token is kept. */
function stripComment(line: string): string {
  const m = /(^|\s)#/.exec(line);
  return m ? line.slice(0, m.index) : line;
}

/**
 * Check every rule in a CODEOWNERS file: each line is a path pattern followed
 * by owners (`@user`, `@org/team` or an email). A pattern with no owners is
 * valid (it removes ownership) but does not count as an owned rule.
 */
export function analyzeCodeowners(text: string): CodeownersAnalysis {
  const problems: CodeownersProblem[] = [];
  let rules = 0;
  let ownedRules = 0;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    const body = stripComment(raw).trim();
    if (!body) return;
    const [pattern, ...owners] = body.split(/\s+/) as [string, ...string[]];
    rules++;
    if (pattern.startsWith("@") || (EMAIL_RE.test(pattern) && !pattern.includes("/"))) {
      problems.push({
        line,
        kind: "missing-pattern",
        value: pattern,
        reason: "is read as the path pattern, so the line has no pattern and assigns nobody; start it with `*` (all files) or a path",
      });
      return;
    }
    const bad = patternProblem(pattern);
    if (bad) {
      problems.push({ line, kind: "unsupported-pattern", value: pattern, reason: bad });
      return;
    }
    let valid = 0;
    for (const owner of owners) {
      const p = ownerProblem(owner);
      if (p) problems.push({ line, value: owner, ...p });
      else valid++;
    }
    if (valid > 0) ownedRules++;
  });
  return { rules, ownedRules, problems };
}

/** `line 4: owner @YOUR_GITHUB_USERNAME is a template placeholder, not a GitHub account` */
export function formatCodeownersProblem(p: CodeownersProblem): string {
  const what = p.kind === "unsupported-pattern" || p.kind === "missing-pattern" ? "pattern" : "owner";
  return `line ${p.line}: ${what} ${p.value} ${p.reason}`;
}
