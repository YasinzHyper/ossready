/**
 * Recognise the licence in a LICENSE / COPYING text and compare it with a
 * package.json `license` SPDX id. Used by `doctor` (`pkg-license`) and by
 * `ossready badges` when package.json has no licence. Only the common
 * open-source licences are recognised; anything else returns `undefined` and
 * is never second-guessed.
 */

/** Text with every whitespace run (line wraps, indentation) collapsed to one space. */
function flat(text: string): string {
  return text.replace(/\s+/g, " ");
}

/** The GNU licence a text is, from its upper-case heading (the body mentions the other GNU licences in mixed case). */
function gnuLicense(t: string): string | undefined {
  const heading = /GNU (AFFERO |LESSER |LIBRARY )?GENERAL PUBLIC LICENSE/.exec(t);
  if (!heading) return undefined;
  const version = /Version (\d(?:\.\d)?)/i.exec(t.slice(heading.index, heading.index + 200))?.[1];
  const kind = heading[1]?.trim();
  if (kind === "AFFERO") return version === "3" ? "AGPL-3.0" : undefined;
  if (kind === "LESSER") return version === "3" ? "LGPL-3.0" : version === "2.1" ? "LGPL-2.1" : undefined;
  if (kind === "LIBRARY") return version === "2" ? "LGPL-2.0" : undefined;
  return version === "3" ? "GPL-3.0" : version === "2" ? "GPL-2.0" : undefined;
}

/**
 * SPDX id of a licence text when it is recognisable, else `undefined`.
 * GNU licences come back as the bare id (`GPL-3.0`); `sameLicense` accepts
 * the `-only` / `-or-later` / `+` forms of it.
 */
export function detectLicenseSpdx(text: string): string | undefined {
  const t = flat(text);
  const gnu = gnuLicense(t);
  if (gnu) return gnu;
  if (/Mozilla Public License,? [Vv]ersion 2\.0/.test(t)) return "MPL-2.0";
  if (/Apache License/i.test(t) && /Version 2\.0/i.test(t)) return "Apache-2.0";
  if (/This is free and unencumbered software released into the public domain/i.test(t)) return "Unlicense";
  if (/Boost Software License\s*[-\u2013\u2014]?\s*Version 1\.0/i.test(t)) return "BSL-1.0";
  if (/CC0 1\.0 Universal/i.test(t)) return "CC0-1.0";
  if (/^\s*MIT No Attribution/i.test(t)) return "MIT-0";
  if (/^\s*MIT License/i.test(t) || /Permission is hereby granted, free of charge/i.test(t)) return "MIT";
  if (/Permission to use, copy, modify,? and(?:\/or)? distribute this software for any purpose with or without fee is hereby granted/i.test(t)) {
    // 0BSD is the ISC text without the keep-this-notice condition.
    return /provided that the above copyright notice and this permission notice appear in all copies/i.test(t)
      ? "ISC"
      : "0BSD";
  }
  if (/Redistribution and use in source and binary forms, with or without modification, are permitted/i.test(t)) {
    if (/All advertising materials mentioning features or use of this software/i.test(t)) return "BSD-4-Clause";
    if (/Neither the name of/i.test(t) || /endorse or promote products derived from this software/i.test(t)) {
      return "BSD-3-Clause";
    }
    return "BSD-2-Clause";
  }
  return undefined;
}

/** `GPL-3.0-or-later` / `GPL-3.0-only` / `GPL-3.0+` -> `gpl-3.0`. */
function baseId(id: string): string {
  return id.trim().toLowerCase().replace(/(-only|-or-later|\+)$/, "");
}

/**
 * Whether a package.json `license` id agrees with the licence `detected` in
 * the LICENSE file. Case-insensitive; the GNU `-only` / `-or-later` / `+`
 * forms match the bare id; a declared variant of the detected family passes
 * (`BSD-3-Clause-Clear`, `BSD-2-Clause-Patent` over a BSD text); and
 * `LGPL-3.0` passes over the GPL-3.0 text it is an addendum to (the GPL is
 * usually COPYING, the LGPL COPYING.LESSER).
 */
export function sameLicense(declared: string, detected: string): boolean {
  const a = baseId(declared);
  const b = baseId(detected);
  if (a === b || a.startsWith(`${b}-`)) return true;
  return a === "lgpl-3.0" && b === "gpl-3.0";
}

/** package.json `license` values that are not an SPDX expression to compare (`SEE LICENSE IN <file>`, expressions). */
export function comparableLicense(declared: string): boolean {
  if (/^SEE LICEN[CS]E IN\b/i.test(declared.trim())) return false;
  return !/\s(OR|AND|WITH)\s|[()]/i.test(declared);
}
