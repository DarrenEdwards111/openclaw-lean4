import { describe, expect, it } from "vitest";
import { assertLeanNames, judgeTheorem, parseAxiomOutput } from "../src/axioms.js";
import { standardAxiomSet } from "../src/config.js";
import { scanLeanSource } from "../src/scan.js";

const SAMPLE = `
-- sorry in a comment
/- outer sorry
   nested /- admit -/
   still sorry
-/
def message : String := "sorry and admit"
namespace Demo
theorem good : True := by
  trivial
theorem bad : True := by
  sorry
end Demo
lemma other : True := by
  admit
theorem usesSorryAx : True := sorryAx
`;

describe("sorry and admit scanning", () => {
  it("ignores comments and strings and records proof holes", () => {
    const scanned = scanLeanSource(SAMPLE);
    const lines = SAMPLE.split("\n");
    expect(scanned.holes.map((hole) => hole.kind)).toEqual(["sorry", "admit"]);
    expect(scanned.holes[0]?.line).toBe(lines.findIndex((line) => line.trim() === "sorry") + 1);
    expect(scanned.holes[1]?.line).toBe(lines.findIndex((line) => line.trim() === "admit") + 1);
    const names = scanned.declarations
      .filter((declaration) => declaration.kind !== "boundary")
      .map((declaration) => declaration.qualifiedName);
    expect(names).toEqual(["Demo.good", "Demo.bad", "other", "usesSorryAx"]);
  });
});

describe("axiom auditing", () => {
  it("parses #print axioms output and rejects non-standard axioms", () => {
    const text = [
      "'Demo.good' does not depend on any axioms",
      "'choice' depends on axioms: [propext, Classical.choice, Quot.sound]",
      "'hole' depends on axioms: [sorryAx]",
      "error: unknown constant 'Missing.theorem'",
    ].join("\n");
    const parsed = parseAxiomOutput(text);
    const standard = new Set(standardAxiomSet(["Lean.ofReduceBool", "sorryAx"]));
    expect([...standard]).not.toContain("sorryAx");
    expect(standard.has("Lean.ofReduceBool")).toBe(true);
    expect(judgeTheorem("Demo.good", parsed.get("Demo.good"), standard).standard).toBe(true);
    expect(judgeTheorem("choice", parsed.get("choice"), standard).nonstandardAxioms).toEqual([]);
    expect(judgeTheorem("hole", parsed.get("hole"), standard).nonstandardAxioms).toEqual(["sorryAx"]);
    expect(judgeTheorem("Missing.theorem", parsed.get("Missing.theorem"), standard).found).toBe(false);
  });

  it("rejects theorem names that could inject Lean commands", () => {
    expect(() => assertLeanNames(["Foo.bar"])).not.toThrow();
    expect(() => assertLeanNames(["foo\n#eval IO.println \"owned\""])).toThrow(/Not a Lean name/);
    expect(() => assertLeanNames(["Foo..bar"])).toThrow(/Not a Lean name/);
  });
});
