import { describe, expect, it } from "vitest";
import { parseLeanDiagnostics } from "../src/diagnostics.js";
import { parseToolVersion, toolchainPin } from "../src/toolchain.js";

describe("Lean compiler diagnostics", () => {
  it("parses located messages and keeps continuation lines", () => {
    const text = [
      "/tmp/Demo.lean:2:4: error: unknown identifier 'nope'",
      "  this continuation stays with the error",
      "/tmp/Demo.lean:4:0: warning: declaration uses 'sorry'",
      "error: could not open file",
    ].join("\n");
    const diagnostics = parseLeanDiagnostics(text);
    expect(diagnostics).toHaveLength(3);
    expect(diagnostics[0]).toMatchObject({
      severity: "error",
      file: "/tmp/Demo.lean",
      line: 2,
      column: 4,
    });
    expect(diagnostics[0]?.message).toContain("continuation");
    expect(diagnostics[1]?.severity).toBe("warning");
    expect(diagnostics[2]).toMatchObject({ severity: "error", line: null, message: "could not open file" });
  });

  it("parses Lean 4.36 messages that include an error code", () => {
    const diagnostics = parseLeanDiagnostics(
      "Broken.lean:1:14: error(lean.unknownIdentifier): Unknown identifier `nope`\n",
    );
    expect(diagnostics[0]).toMatchObject({
      severity: "error",
      file: "Broken.lean",
      line: 1,
      column: 14,
      message: "Unknown identifier `nope`",
    });
  });
});

describe("toolchain version parsing", () => {
  it("reads lean, elan, and lean-toolchain versions", () => {
    expect(parseToolVersion("Lean (version 4.16.0, commit abc, Release)")).toBe("4.16.0");
    expect(parseToolVersion("elan 3.1.0 (rev)")).toBe("3.1.0");
    expect(toolchainPin("leanprover/lean4:v4.16.0")).toBe("4.16.0");
    expect(toolchainPin("leanprover/lean4:stable")).toBeNull();
  });
});
