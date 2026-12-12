import { describe, expect, it } from "vitest";
import { parseHover, parsePlainGoal, parsePlainTermGoal, parsePublishDiagnostics } from "../src/lsp/parse.js";

describe("Lean goal payloads", () => {
  it("parses plain goals and a missing goal", () => {
    expect(parsePlainGoal({ rendered: "⊢ True", goals: ["⊢ True", "n : Nat"] })).toEqual({
      rendered: "⊢ True",
      goals: ["⊢ True", "n : Nat"],
    });
    expect(parsePlainGoal(null)).toEqual({ rendered: "", goals: [] });
  });

  it("parses term goals and hover markup", () => {
    expect(parsePlainTermGoal({ goal: "⊢ Nat", range: {} })).toBe("⊢ Nat");
    expect(parsePlainTermGoal(null)).toBeNull();
    expect(
      parseHover({
        contents: [
          { kind: "markdown", value: "Nat" },
          { language: "lean", value: "n : Nat" },
        ],
      }),
    ).toBe("Nat\nn : Nat");
    expect(parseHover({ contents: "True" })).toBe("True");
  });

  it("converts LSP diagnostics to 1-based positions", () => {
    const parsed = parsePublishDiagnostics({
      uri: "file:///tmp/Demo.lean",
      diagnostics: [
        {
          severity: 1,
          message: "unknown identifier",
          range: { start: { line: 3, character: 4 }, end: { line: 3, character: 8 } },
        },
      ],
    });
    expect(parsed?.diagnostics[0]).toMatchObject({
      severity: "error",
      line: 4,
      column: 5,
      message: "unknown identifier",
    });
  });
});
