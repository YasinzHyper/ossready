import type { ScaffoldOptions } from "./types.js";

/**
 * The reporting contact after "responsible for enforcement": the email, else
 * the maintainer's GitHub profile (instead of a placeholder), else nothing.
 */
export function codeOfConductContact(opts: { cocEmail: string; githubOwner?: string }): string {
  const email = opts.cocEmail.trim();
  const owner = opts.githubOwner?.trim();
  return email
    ? ` at **${email}**`
    : owner
      ? ` (currently [@${owner}](https://github.com/${owner}))`
      : "";
}

export function codeOfConductText(
  opts: Pick<ScaffoldOptions, "name" | "cocEmail"> & { githubOwner?: string },
): string {
  const { name } = opts;
  const contact = codeOfConductContact(opts);
  return `# Contributor Covenant Code of Conduct

## Our Pledge

We as members, contributors, and leaders of **${name}** pledge to make participation
in our community a harassment-free experience for everyone, regardless of age, body
size, visible or invisible disability, ethnicity, sex characteristics, gender identity
and expression, level of experience, education, socio-economic status, nationality,
personal appearance, race, caste, color, religion, or sexual identity and orientation.

We pledge to act and interact in ways that contribute to an open, welcoming, diverse,
inclusive, and healthy community.

## Our Standards

Examples of behavior that contributes to a positive environment include:

- Demonstrating empathy and kindness toward other people
- Being respectful of differing opinions, viewpoints, and experiences
- Giving and gracefully accepting constructive feedback
- Accepting responsibility and apologizing to those affected by our mistakes
- Focusing on what is best for the overall community

Examples of unacceptable behavior include:

- The use of sexualized language or imagery, and sexual attention or advances of any kind
- Trolling, insulting or derogatory comments, and personal or political attacks
- Public or private harassment
- Publishing others' private information without their explicit permission
- Other conduct which could reasonably be considered inappropriate in a professional setting

## Enforcement Responsibilities

Community leaders are responsible for clarifying and enforcing our standards of
acceptable behavior and will take appropriate and fair corrective action in response
to behavior they deem inappropriate, threatening, offensive, or harmful.

## Scope

This Code of Conduct applies within all community spaces and when an individual is
officially representing the community in public spaces.

## Enforcement

Instances of abusive, harassing, or otherwise unacceptable behavior may be reported
to the community leaders responsible for enforcement${contact}.

All complaints will be reviewed and investigated promptly and fairly.

## Attribution

This Code of Conduct is adapted from the [Contributor Covenant][homepage], version 2.1,
available at https://www.contributor-covenant.org/version/2/1/code_of_conduct.html.

[homepage]: https://www.contributor-covenant.org
`;
}
