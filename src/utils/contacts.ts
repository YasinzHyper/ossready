/**
 * Placeholder reporting contacts in a Code of Conduct or security policy, for
 * the `report-contacts` doctor check. A CODE_OF_CONDUCT.md that tells people to
 * report harassment to `conduct@example.com`, or a SECURITY.md whose advisory
 * link points at `github.com/OWNER/...`, exists (so the file checks pass) but
 * sends every report nowhere. Pure: no I/O.
 */

/** One placeholder contact in a file. */
export interface ContactProblem {
  /** 1-based line number */
  line: number;
  kind: "placeholder-email" | "placeholder-text" | "placeholder-link";
  /** The placeholder as written */
  value: string;
}

/**
 * Domains reserved for documentation and testing, which never deliver mail:
 * `example.com` / `.net` / `.org` (RFC 2606) and the `.example`, `.invalid`,
 * `.test` and `.localhost` top-level domains (RFC 2606 / RFC 6761).
 */
export function isReservedEmailDomain(domain: string): boolean {
  const d = domain.toLowerCase().replace(/\.$/, "");
  if (["example.com", "example.net", "example.org", "localhost"].includes(d)) return true;
  if (/\.(?:example\.com|example\.net|example\.org)$/.test(d)) return true;
  return /\.(?:example|invalid|test|localhost)$/.test(d);
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;
/** Contributor Covenant's own fill-ins: `[INSERT CONTACT METHOD]` (2.x), `[INSERT EMAIL ADDRESS]` (1.4). */
const INSERT_RE = /\[INSERT [A-Z][A-Z ]*\]/gi;
/** GitHub links whose owner is a template placeholder (`OWNER`, `YOUR_USERNAME`, `<owner>`, ...). */
const LINK_RE =
  /github\.com\/(OWNER|USERNAME|ORG|YOUR[-_A-Z]+|your[-_][-_a-z]+|yourname|yourusername|yourorg|<[^>/\s]+>)\//g;

/** Blank out `<!-- -->` comments (keeping newlines), so maintainer notes are not reported. */
function stripHtmlComments(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, " "));
}

/** Every placeholder contact in `text`, in file order. */
export function findContactPlaceholders(text: string): ContactProblem[] {
  const problems: ContactProblem[] = [];
  const lines = stripHtmlComments(text.replace(/^\uFEFF/, "")).split(/\r?\n/);
  lines.forEach((content, i) => {
    const line = i + 1;
    const found: { index: number; problem: ContactProblem }[] = [];
    for (const m of content.matchAll(EMAIL_RE)) {
      if (isReservedEmailDomain(m[1] ?? "")) {
        found.push({ index: m.index ?? 0, problem: { line, kind: "placeholder-email", value: m[0] } });
      }
    }
    for (const m of content.matchAll(INSERT_RE)) {
      found.push({ index: m.index ?? 0, problem: { line, kind: "placeholder-text", value: m[0] } });
    }
    for (const m of content.matchAll(LINK_RE)) {
      found.push({ index: m.index ?? 0, problem: { line, kind: "placeholder-link", value: m[0] } });
    }
    found.sort((a, b) => a.index - b.index);
    for (const f of found) problems.push(f.problem);
  });
  return problems;
}

/** `line 46: conduct@example.com is a placeholder address on a reserved domain that never receives mail` */
export function formatContactProblem(p: ContactProblem): string {
  switch (p.kind) {
    case "placeholder-email":
      return `line ${p.line}: ${p.value} is a placeholder address on a reserved domain that never receives mail`;
    case "placeholder-text":
      return `line ${p.line}: ${p.value} is a template placeholder, not a contact`;
    case "placeholder-link":
      return `line ${p.line}: ${p.value} links a placeholder GitHub owner, not a real account`;
  }
}
