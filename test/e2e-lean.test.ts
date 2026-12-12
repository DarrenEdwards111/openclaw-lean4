import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../src/config.js";
import { findExecutable } from "../src/process.js";
import { leanAudit, leanCheck, leanGoals } from "../src/tools.js";

const lean = findExecutable("lean", null);
const forced = process.env.LEAN_E2E === "1";
const skipped = process.env.LEAN_E2E === "0" || (!lean && !forced);

describe.skipIf(skipped)("real Lean 4", () => {
  const config = resolveConfig({ commandTimeoutMs: 90_000, lspRequestTimeoutMs: 90_000 });

  it("fails closed when LEAN_E2E=1 but lean is absent", () => {
    expect(lean, "Set up elan so `lean` is on PATH, or unset LEAN_E2E.").toBeTruthy();
  });

  it("typechecks a snippet and reports a real error", async () => {
    const ok = await leanCheck({ snippet: "theorem t : True := trivial\n" }, config);
    expect(ok.code).toBe("checked");
    expect(ok.succeeded).toBe(true);
    expect(ok.process?.exitCode).toBe(0);

    const bad = await leanCheck({ snippet: "def broken := nope\n" }, config);
    expect(bad.succeeded).toBe(false);
    expect(bad.errorCount).toBeGreaterThan(0);
    expect(bad.diagnostics.some((diagnostic) => diagnostic.severity === "error")).toBe(true);
    expect(bad.process?.exitCode).not.toBe(0);
  }, 90_000);

  it("audits a standard proof and rejects sorry", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lean4-e2e-"));
    const good = path.join(dir, "Good.lean");
    const hole = path.join(dir, "Hole.lean");
    writeFileSync(good, "theorem trivial_true : True := trivial\n\ntheorem choice (P : Prop) : P ∨ ¬P := Classical.em P\n");
    writeFileSync(hole, "theorem hole : True := by\n  sorry\n");

    const passed = await leanAudit({ workspace: dir, file: good }, config);
    expect(passed.ok).toBe(true);
    expect(passed.verified).toBe(true);
    expect(passed.theorems.map((theorem) => theorem.name).sort()).toEqual(["choice", "trivial_true"]);
    expect(passed.theorems.find((theorem) => theorem.name === "choice")?.axioms).toContain("Classical.choice");

    const failed = await leanAudit({ workspace: dir, file: hole }, config);
    expect(failed.verified).toBe(false);
    expect(failed.holesInScope.some((item) => item.kind === "sorry")).toBe(true);
    expect(failed.theorems.some((theorem) => theorem.nonstandardAxioms.includes("sorryAx"))).toBe(true);
  }, 90_000);

  it("reads a tactic goal from the language server", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lean4-e2e-goal-"));
    const file = path.join(dir, "Goal.lean");
    writeFileSync(file, "theorem hole : True := by\n  sorry\n");
    let result = await leanGoals({ workspace: dir, file, line: 1, mode: "goal" }, config);
    if (result.fileProcessing && result.goals.length === 0) {
      result = await leanGoals({ workspace: dir, file, line: 1, mode: "goal" }, config);
    }
    expect(result.ok).toBe(true);
    expect(result.goals.join("\n")).toMatch(/True/);
  }, 90_000);

  it("audits Unicode-named theorems and rejects a non-standard axiom behind one", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lean4-e2e-unicode-"));
    const file = path.join(dir, "Unicode.lean");
    writeFileSync(file, "axiom forbidden : False\n\ntheorem clean : True := True.intro\n\ntheorem naïve : False := forbidden\n");
    const result = await leanAudit({ workspace: dir, file }, config);
    expect(result.theorems.map((theorem) => theorem.name).sort()).toEqual(["clean", "naïve"]);
    expect(result.theorems.find((theorem) => theorem.name === "naïve")?.nonstandardAxioms).toContain("forbidden");
    expect(result.coverage.unsupported).toEqual([]);
    expect(result.verified).toBe(false);
  }, 90_000);
});
