import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectBadges } from "../src/commands/badges.js";
import { runDoctor, type DoctorReport } from "../src/commands/doctor.js";
import { comparableLicense, detectLicenseSpdx, sameLicense } from "../src/utils/license.js";

// Opening lines of the real licence texts, wrapped as they are in the files.
const TEXTS: Record<string, string> = {
  "GPL-3.0": `                    GNU GENERAL PUBLIC LICENSE
                       Version 3, 29 June 2007

 Copyright (C) 2007 Free Software Foundation, Inc. <https://fsf.org/>
  13. Use with the GNU Affero General Public License.
`,
  "GPL-2.0": `                    GNU GENERAL PUBLIC LICENSE
                       Version 2, June 1991
 ...use the GNU Lesser General Public License instead of this License.
`,
  "LGPL-3.0": `                   GNU LESSER GENERAL PUBLIC LICENSE
                       Version 3, 29 June 2007
  As used herein, "this License" refers to version 3 of the GNU Lesser
General Public License, and the "GNU GPL" refers to version 3 of the GNU
General Public License.
`,
  "LGPL-2.1": `                  GNU LESSER GENERAL PUBLIC LICENSE
                       Version 2.1, February 1999
`,
  "LGPL-2.0": `                  GNU LIBRARY GENERAL PUBLIC LICENSE
                       Version 2, June 1991
`,
  "AGPL-3.0": `                    GNU AFFERO GENERAL PUBLIC LICENSE
                       Version 3, 19 November 2007
`,
  "MPL-2.0": `Mozilla Public License Version 2.0
==================================
    means either the GNU General Public License, Version 2.0, the GNU
    Lesser General Public License, Version 2.1, the GNU Affero General
`,
  "Apache-2.0": `                                 Apache License
                           Version 2.0, January 2004
`,
  MIT: `MIT License

Copyright (c) 2026 Octo

Permission is hereby granted, free of charge, to any person obtaining a copy
`,
  "MIT-0": `MIT No Attribution

Copyright 2026 Octo

Permission is hereby granted, free of charge, to any person obtaining a copy of this
`,
  ISC: `ISC License

Copyright (c) 2026 Octo

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.
`,
  "0BSD": `Copyright (C) 2026 by Octo

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
`,
  "BSD-2-Clause": `Copyright (c) 2026, Octo

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.
`,
  "BSD-3-Clause": `Copyright (c) 2026, Octo

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.
`,
  "BSD-4-Clause": `Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:
3. All advertising materials mentioning features or use of this software must
   display the following acknowledgement:
4. Neither the name of the copyright holder nor the names of its
`,
  Unlicense: `This is free and unencumbered software released into the public domain.
`,
  "BSL-1.0": `Boost Software License - Version 1.0 - August 17th, 2003
`,
  "CC0-1.0": `Creative Commons Legal Code

CC0 1.0 Universal
`,
};

describe("detectLicenseSpdx", () => {
  for (const [id, text] of Object.entries(TEXTS)) {
    it(`recognises ${id}`, () => {
      expect(detectLicenseSpdx(text)).toBe(id);
    });
  }

  it("leaves other texts alone", () => {
    expect(detectLicenseSpdx("Custom terms: all rights reserved.\n")).toBeUndefined();
    expect(detectLicenseSpdx("GNU GENERAL PUBLIC LICENSE\nVersion 1, February 1989\n")).toBeUndefined();
    // EPL-2.0 names the GPL as a secondary licence, in mixed case.
    expect(
      detectLicenseSpdx("Eclipse Public License - v 2.0\n... the GNU General Public License, Version 2.0, ...\n"),
    ).toBeUndefined();
  });
});

describe("sameLicense", () => {
  it("matches ids case-insensitively and the GNU -only / -or-later / + forms", () => {
    expect(sameLicense("mit", "MIT")).toBe(true);
    expect(sameLicense("GPL-3.0-or-later", "GPL-3.0")).toBe(true);
    expect(sameLicense("GPL-3.0-only", "GPL-3.0")).toBe(true);
    expect(sameLicense("GPL-2.0+", "GPL-2.0")).toBe(true);
    expect(sameLicense("LGPL-2.1-or-later", "LGPL-2.1")).toBe(true);
  });

  it("accepts declared variants of the detected family and LGPL-3.0 over the GPL-3.0 text", () => {
    expect(sameLicense("BSD-3-Clause-Clear", "BSD-3-Clause")).toBe(true);
    expect(sameLicense("BSD-2-Clause-Patent", "BSD-2-Clause")).toBe(true);
    expect(sameLicense("LGPL-3.0-or-later", "GPL-3.0")).toBe(true);
  });

  it("rejects different licences", () => {
    expect(sameLicense("MIT", "GPL-3.0")).toBe(false);
    expect(sameLicense("GPL-3.0", "AGPL-3.0")).toBe(false);
    expect(sameLicense("GPL-2.0-or-later", "GPL-3.0")).toBe(false);
    expect(sameLicense("BSD-3-Clause", "BSD-2-Clause")).toBe(false);
    expect(sameLicense("ISC", "0BSD")).toBe(false);
    expect(sameLicense("UNLICENSED", "MIT")).toBe(false);
    expect(sameLicense("GPL-3.0", "LGPL-3.0")).toBe(false);
  });

  it("does not compare SPDX expressions or SEE LICENSE IN", () => {
    expect(comparableLicense("MIT")).toBe(true);
    expect(comparableLicense("(MIT OR GPL-3.0)")).toBe(false);
    expect(comparableLicense("GPL-3.0-or-later WITH Classpath-exception-2.0")).toBe(false);
    expect(comparableLicense("SEE LICENSE IN LICENSE.md")).toBe(false);
  });
});

const PKG = {
  name: "lic-lib",
  version: "1.0.0",
  description: "x",
  main: "./index.js",
  files: ["index.js"],
};

async function repo(license: string, files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ossready-license-"));
  await writeFile(join(dir, "package.json"), JSON.stringify({ ...PKG, license }), "utf8");
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text, "utf8");
  return dir;
}

function pkgLicense(report: DoctorReport) {
  return report.results.find((r) => r.id === "pkg-license");
}

describe("doctor pkg-license with more licence texts", () => {
  it("fails when package.json and the LICENSE text disagree", async () => {
    const r = pkgLicense(await runDoctor(await repo("MIT", { LICENSE: TEXTS["GPL-3.0"] })));
    expect(r).toMatchObject({ ok: false, detail: 'package.json says "MIT" but LICENSE looks like GPL-3.0; make them match' });
    const bsd = pkgLicense(await runDoctor(await repo("BSD-3-Clause", { LICENSE: TEXTS["BSD-2-Clause"] })));
    expect(bsd).toMatchObject({ ok: false, detail: expect.stringContaining("LICENSE looks like BSD-2-Clause") });
    const isc = pkgLicense(await runDoctor(await repo("MIT", { "LICENSE.md": TEXTS.ISC })));
    expect(isc).toMatchObject({ ok: false, detail: expect.stringContaining("LICENSE.md looks like ISC") });
  });

  it("passes matching ids, GNU -or-later forms, LGPL over COPYING and SEE LICENSE IN", async () => {
    for (const [license, files] of [
      ["ISC", { LICENSE: TEXTS.ISC }],
      ["GPL-3.0-or-later", { COPYING: TEXTS["GPL-3.0"] }],
      ["AGPL-3.0-only", { LICENSE: TEXTS["AGPL-3.0"] }],
      ["LGPL-3.0-or-later", { COPYING: TEXTS["GPL-3.0"], "COPYING.LESSER": TEXTS["LGPL-3.0"] }],
      ["SEE LICENSE IN LICENSE", { LICENSE: TEXTS.MIT }],
    ] as const) {
      expect(pkgLicense(await runDoctor(await repo(license, files)))?.ok, license).toBe(true);
    }
  });
});

describe("badges license from the LICENSE text", () => {
  it("uses the shared detector when package.json has no license", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ossready-license-badge-"));
    await writeFile(join(dir, "LICENSE"), TEXTS["BSD-2-Clause"], "utf8");
    const r = await detectBadges(dir, { noGitConfig: true, githubOwner: "octo" });
    expect(r.badges.map((b) => b.label)).toEqual(["License: BSD-2-Clause"]);
  });
});
