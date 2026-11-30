import { builtinModules } from "node:module";

/**
 * npm's rules for the `name` of a new package (the same ones the registry and
 * `validate-npm-package-name` enforce), so `ossready init` never scaffolds a
 * package that `npm publish` would refuse and `doctor` can flag one that will.
 */
const MAX_LENGTH = 214;
const RESERVED = new Set(["node_modules", "favicon.ico"]);
const SPECIAL_CHARS_RE = /[~'!()*]/;
const SCOPED_RE = /^@([^/]+)\/([^/]+)$/;
/** Like npm, only bare core names (`http`, `fs`); `node:`-only ones such as `node:test` stay free. */
const CORE_MODULES = new Set(builtinModules);

/** Why npm would reject `name` for a new package, or `undefined` when it is fine. */
export function npmNameProblem(name: string): string | undefined {
  if (!name) return "it is empty";
  if (name.trim() !== name) return "it has leading or trailing spaces";
  if (name.length > MAX_LENGTH) return `it is longer than ${MAX_LENGTH} characters`;
  if (name.startsWith(".")) return "it starts with a period";
  if (name.startsWith("_")) return "it starts with an underscore";
  if (RESERVED.has(name.toLowerCase())) return `"${name}" is reserved`;
  if (CORE_MODULES.has(name)) return `"${name}" is a Node.js core module name`;
  if (name.toLowerCase() !== name) return "it contains capital letters";
  if (SPECIAL_CHARS_RE.test(name.split("/").pop() ?? name)) {
    return "it contains one of ~ ' ! ( ) *";
  }
  if (encodeURIComponent(name) === name) return undefined;
  const scoped = SCOPED_RE.exec(name);
  if (scoped) {
    const [, scope, pkg] = scoped;
    if (pkg.startsWith(".") || pkg.startsWith("_")) {
      return "the part after the scope starts with a period or underscore";
    }
    if (encodeURIComponent(scope) === scope && encodeURIComponent(pkg) === pkg) return undefined;
  }
  return name.startsWith("@")
    ? 'scoped names must look like "@scope/name" with URL-safe characters'
    : "it contains characters that are not URL-safe (use letters, digits, - . _ or @scope/name)";
}

/**
 * Best-effort valid name derived from `name` (e.g. a directory called `My Lib`
 * becomes `my-lib`), for "try --name ..." hints. `undefined` when nothing usable is left.
 */
export function suggestNpmName(name: string): string | undefined {
  const scoped = SCOPED_RE.exec(name.trim());
  const clean = (part: string) =>
    part
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^[._-]+|-+$/g, "")
      .replace(/-{2,}/g, "-");
  const suggestion = scoped
    ? `@${clean(scoped[1])}/${clean(scoped[2])}`
    : clean(name).slice(0, MAX_LENGTH);
  if (!suggestion || suggestion === name || /^@\/|\/$/.test(suggestion)) return undefined;
  return npmNameProblem(suggestion) ? undefined : suggestion;
}
