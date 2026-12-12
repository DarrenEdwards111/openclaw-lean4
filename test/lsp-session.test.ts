import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { activeSessionCount, queryLeanServer } from "../src/lsp/session.js";
import { isAlive, listTrackedPids } from "../src/process.js";

const fixture = fileURLToPath(new URL("./fixtures/fake-lean-server.mjs", import.meta.url));

describe("Lean language server session", () => {
  it("queries goals and hover, then shuts the server down", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "lean4-lsp-"));
    const file = path.join(workspace, "Demo.lean");
    const text = "theorem t : True := by\n  sorry\n";
    writeFileSync(file, text);
    const before = new Set(listTrackedPids());
    const base = {
      workspace,
      command: process.execPath,
      args: [fixture],
      file,
      text,
      timeoutMs: 5_000,
      idleMs: 30_000,
      maxLifetimeMs: 30_000,
      maxBodyBytes: 200_000,
      maxDiagnostics: 20,
    };
    const goal = await queryLeanServer({ ...base, line: 2, column: 8, mode: "goal" });
    expect(goal.sessionReused).toBe(false);
    expect(goal.fileProcessing).toBe(false);
    expect(goal.goals).toEqual(["goal at 1:7"]);
    expect(goal.rendered).toBe("⊢ True");
    expect(goal.diagnostics[0]).toMatchObject({ severity: "warning", line: 1, column: 2 });

    const hover = await queryLeanServer({ ...base, line: 1, column: 9, mode: "hover" });
    expect(hover.sessionReused).toBe(true);
    expect(hover.hover).toBe("True : Prop");
    expect(activeSessionCount()).toBe(1);

    const spawned = listTrackedPids().filter((pid) => !before.has(pid));
    expect(spawned.length).toBeGreaterThan(0);
    const { closeAllSessions } = await import("../src/lsp/session.js");
    await closeAllSessions();
    expect(activeSessionCount()).toBe(0);
    for (const pid of spawned) {
      const started = Date.now();
      while (isAlive(pid) && Date.now() - started < 2_000) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(isAlive(pid)).toBe(false);
    }
  });
});
