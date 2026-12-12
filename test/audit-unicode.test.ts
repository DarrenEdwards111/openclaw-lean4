import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertLeanNames, axiomQueries } from "../src/axioms.js";
import { LEAN_NAME, resolveConfig } from "../src/config.js";
import { scanLeanSource } from "../src/scan.js";
import { leanAudit } from "../src/tools.js";

const SOURCE = [
  "axiom forbidden : False",
  "theorem clean : True := True.intro",
  "theorem naïve : False := forbidden",
  "",
].join("\n");

function fakeLean(dir: string, output: string[]): string {
  const bin = path.join(dir, "fake-lean.sh");
  writeFileSync(bin, `#!/bin/sh\ncat <<'EOF'\n${output.join("\n")}\nEOF\nexit 0\n`);
  chmodSync(bin, 0o755);
  return bin;
}

describe("Lean name grammar", () => {
  it("accepts Unicode, subscripted, dotted, and quoted names", () => {
    for (const name of ["naïve", "α₁", "Foo.bar", "Ns.naïve_2'", "«odd name».lemma", "π", "ℝ_pos"]) {
      expect(LEAN_NAME.test(name), name).toBe(true);
    }
    expect(() => assertLeanNames(["naïve", "Foo.«a b»"])).not.toThrow();
  });

  it("still rejects anything that could inject a Lean command", () => {
    for (const name of ["", "a b", "a;b", "foo\n#eval 1", "foo\r#eval 1", "Foo..bar", ".foo", "foo.", "λx", "«a\n#eval 1»", "«a»»b"]) {
      expect(LEAN_NAME.test(name), JSON.stringify(name)).toBe(false);
    }
    expect(() => axiomQueries(["ok", "bad name"])).toThrow(/Not a Lean name/);
    expect(axiomQueries(["naïve"])).toBe("#print axioms naïve");
  });
});

describe("scanner names", () => {
  it("keeps Unicode, dotted, and quoted theorem names", () => {
    const scanned = scanLeanSource("namespace A\ntheorem naïve : True := trivial\ntheorem B.c : True := trivial\ntheorem «x y» : True := trivial\nend A\n");
    expect(scanned.declarations.map((declaration) => declaration.qualifiedName)).toEqual(["A.naïve", "A.B.c", "A.«x y»"]);
  });
});

describe.skipIf(process.platform === "win32")("file-wide audit coverage", () => {
  it("audits a Unicode-named theorem that depends on a non-standard axiom", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lean4-unicode-"));
    writeFileSync(path.join(dir, "U.lean"), SOURCE);
    const leanBin = fakeLean(dir, [
      "'clean' does not depend on any axioms",
      "'naïve' depends on axioms: [forbidden]",
    ]);
    const result = await leanAudit({ workspace: dir, file: "U.lean" }, resolveConfig({ leanBin }));
    expect(result.theorems.map((theorem) => theorem.name)).toEqual(["clean", "naïve"]);
    expect(result.theorems.find((theorem) => theorem.name === "naïve")?.nonstandardAxioms).toEqual(["forbidden"]);
    expect(result.verified).toBe(false);
    expect(result.coverage).toEqual({ discovered: 2, audited: 2, unsupported: [], missing: [] });
  });

  it("verifies when every Unicode and ASCII theorem is clean", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lean4-unicode-ok-"));
    writeFileSync(path.join(dir, "U.lean"), "theorem clean : True := True.intro\ntheorem naïve : True := True.intro\n");
    const leanBin = fakeLean(dir, ["'clean' does not depend on any axioms", "'naïve' does not depend on any axioms"]);
    const result = await leanAudit({ workspace: dir, file: "U.lean" }, resolveConfig({ leanBin }));
    expect(result.verified).toBe(true);
    expect(result.coverage.audited).toBe(2);
  });

  it("fails closed when a theorem name cannot be queried", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lean4-unsupported-"));
    writeFileSync(path.join(dir, "U.lean"), "theorem clean : True := True.intro\ntheorem λx : True := True.intro\n");
    const leanBin = fakeLean(dir, ["'clean' does not depend on any axioms"]);
    const result = await leanAudit({ workspace: dir, file: "U.lean" }, resolveConfig({ leanBin }));
    expect(result.verified).toBe(false);
    expect(result.coverage.unsupported).toEqual(["λx"]);
    expect(result.message).toMatch(/unsupported name/);
  });

  it("fails closed when Lean returns no report for a discovered theorem", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lean4-missing-"));
    writeFileSync(path.join(dir, "U.lean"), "theorem clean : True := True.intro\ntheorem other : True := True.intro\n");
    const leanBin = fakeLean(dir, ["'clean' does not depend on any axioms"]);
    const result = await leanAudit({ workspace: dir, file: "U.lean" }, resolveConfig({ leanBin }));
    expect(result.verified).toBe(false);
    expect(result.coverage).toEqual({ discovered: 2, audited: 1, unsupported: [], missing: ["other"] });
  });
});
