import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isAlive, runCommand } from "../src/process.js";

async function waitUntilDead(pid: number): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < 2_000) {
    if (!isAlive(pid)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`process ${pid} is still running`);
}

describe("child process limits", () => {
  it("returns the exit code of a finished command", async () => {
    const result = await runCommand({
      command: process.execPath,
      args: ["-e", "process.exit(3)"],
      cwd: process.cwd(),
      timeoutMs: 5_000,
      maxOutputBytes: 10_000,
    });
    expect(result.exitCode).toBe(3);
    expect(result.timedOut).toBe(false);
    expect(result.spawnError).toBeNull();
  });

  it("kills a timed-out process group, including a grandchild", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lean4-timeout-"));
    const pidFile = path.join(dir, "grandchild.pid");
    const script = `
      const fs = require("node:fs");
      const { spawn } = require("node:child_process");
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], { stdio: "ignore" });
      fs.writeFileSync(process.env.PIDFILE, String(child.pid));
      setInterval(() => {}, 1000);
    `;
    const result = await runCommand({
      command: process.execPath,
      args: ["-e", script],
      cwd: dir,
      timeoutMs: 400,
      maxOutputBytes: 10_000,
      env: { ...process.env, PIDFILE: pidFile },
    });
    expect(result.timedOut).toBe(true);
    const grandchild = Number(readFileSync(pidFile, "utf8"));
    expect(Number.isInteger(grandchild)).toBe(true);
    await waitUntilDead(grandchild);
  });

  it("stops a process that exceeds the output bound", async () => {
    const result = await runCommand({
      command: process.execPath,
      args: ["-e", "process.stdout.write('x'.repeat(100000)); setInterval(() => {}, 1000);"],
      cwd: process.cwd(),
      timeoutMs: 5_000,
      maxOutputBytes: 1_024,
    });
    expect(result.truncated).toBe(true);
    expect(result.stdout.length).toBeLessThanOrEqual(1_024);
  });
});
