import { mkdtempSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ensureScratch, isInside, openWorkspace, resolveContained, WorkspaceError } from "../src/paths.js";

function tempDir(): string {
  return realpathSync(mkdtempSync(path.join(tmpdir(), "lean4-paths-")));
}

describe("workspace containment", () => {
  it("accepts a file inside the workspace and rejects traversal", () => {
    const root = tempDir();
    writeFileSync(path.join(root, "Demo.lean"), "theorem t : True := trivial\n");
    expect(resolveContained(root, "Demo.lean", { mustExist: true })).toBe(path.join(root, "Demo.lean"));
    expect(() => resolveContained(root, "../etc/passwd")).toThrow(WorkspaceError);
    expect(() => resolveContained(root, "/etc/passwd", { mustExist: true })).toThrow(WorkspaceError);
    expect(() => resolveContained(root, "bad\0.lean")).toThrow(/null byte/);
  });

  it("rejects a symlink that points outside the workspace", () => {
    const root = tempDir();
    const outside = tempDir();
    writeFileSync(path.join(outside, "secret.lean"), "sorry\n");
    symlinkSync(outside, path.join(root, "escape"));
    expect(() => resolveContained(root, "escape/secret.lean", { mustExist: true })).toThrow(/symlink/);
  });

  it("rejects a scratch directory that is a symlink to the outside", () => {
    const root = tempDir();
    const outside = tempDir();
    symlinkSync(outside, path.join(root, ".openclaw-lean4"));
    expect(() => ensureScratch(root)).toThrow(WorkspaceError);
  });

  it("keeps a requested workspace inside the configured root", () => {
    const root = tempDir();
    const child = path.join(root, "proj");
    mkdirSync(child);
    const outside = tempDir();
    expect(openWorkspace(child, root)).toBe(child);
    expect(() => openWorkspace(outside, root)).toThrow(/workspaceRoot/);
    expect(isInside(root, root)).toBe(true);
  });
});
