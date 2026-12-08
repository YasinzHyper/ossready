import { githubRepoName } from "../utils/github.js";
import type { ScaffoldOptions } from "./types.js";

type SecurityMdOptions = Pick<ScaffoldOptions, "name"> & {
  githubOwner?: string;
  securityEmail?: string;
};

/**
 * The "how to report" block of SECURITY.md. Without a GitHub owner it carries
 * the `OWNER` advisory link (and `security@example.com` without an email),
 * which `ossready doctor --fix` swaps for the owner's block once it is known.
 */
export function securityReportingText(opts: SecurityMdOptions): string {
  const { name } = opts;
  const repo = githubRepoName(name);
  const owner = opts.githubOwner?.trim();
  const email = opts.securityEmail?.trim();

  let reporting: string;
  if (owner && email) {
    reporting = `Report privately via:

1. **GitHub Security Advisories** — open a private advisory with
   [Report a vulnerability](https://github.com/${owner}/${repo}/security/advisories/new).
2. **Email** — send details to \`${email}\`.

<!-- Maintainers: enable "Private vulnerability reporting" under Settings → Code security so this link works. -->`;
  } else if (owner) {
    reporting = `Report privately via **GitHub Security Advisories**: open a private advisory with
[Report a vulnerability](https://github.com/${owner}/${repo}/security/advisories/new).

<!-- Maintainers: enable "Private vulnerability reporting" under Settings → Code security so this link works. -->`;
  } else if (email) {
    reporting = `Report privately instead:

1. **GitHub Security Advisories** — open a private advisory via
   [Report a vulnerability](https://github.com/OWNER/${repo}/security/advisories/new)
   (replace \`OWNER\` with your GitHub username or organization).
2. **Email** — send details to \`${email}\`.`;
  } else {
    reporting = `Report privately instead:

1. **GitHub Security Advisories** — open a private advisory via
   [Report a vulnerability](https://github.com/OWNER/${repo}/security/advisories/new)
   (replace \`OWNER\` with your GitHub username or organization).
2. **Email** — send details to \`security@example.com\` (replace with a real contact).`;
  }
  return reporting;
}

export function securityMdText(opts: SecurityMdOptions): string {
  const { name } = opts;
  const reporting = securityReportingText(opts);

  return `# Security Policy

## Supported Versions

Use this section to tell users which versions of **${name}** receive security updates.

| Version | Supported          |
| ------- | ------------------ |
| 0.1.x   | :white_check_mark: |
| < 0.1   | :x:                |

## Reporting a Vulnerability

Please **do not** file a public GitHub issue for security vulnerabilities in ${name}.

${reporting}

Include as much detail as you can:

- Description of the issue and impact
- Steps to reproduce
- Affected versions / commit SHAs
- Any known workarounds or mitigations

We will acknowledge reports as soon as practical and coordinate a disclosure timeline with you.
`;
}
