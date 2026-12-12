import { spawn, type ChildProcess } from "node:child_process";
import { constants } from "node:fs";
import { accessSync } from "node:fs";
import path from "node:path";
import { buildChildEnv } from "./env.js";

const CHILD_KEY = Symbol.for("openclaw-lean4.child-processes");

type ChildSet = Set<ChildProcess>;

function childSet(): ChildSet {
  const globalState = globalThis as typeof globalThis & { [CHILD_KEY]?: ChildSet };
  const existing = globalState[CHILD_KEY];
  if (existing) {
    for (const child of existing) {
      killProcessGroup(child);
    }
    existing.clear();
    return existing;
  }
  const created: ChildSet = new Set();
  globalState[CHILD_KEY] = created;
  return created;
}

const children = childSet();

export function killProcessGroup(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) {
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // The process has already exited.
    }
  }
}

export function trackChild(child: ChildProcess): void {
  children.add(child);
  const forget = (): void => {
    children.delete(child);
  };
  child.once("exit", forget);
  child.once("error", () => {
    killProcessGroup(child);
    forget();
  });
}

export function listTrackedPids(): number[] {
  const pids: number[] = [];
  for (const child of children) {
    if (child.pid) {
      pids.push(child.pid);
    }
  }
  return pids;
}

export function spawnTracked(
  command: string,
  args: string[],
  options: {
    cwd: string;
    env?: NodeJS.ProcessEnv;
    stdio: ["ignore" | "pipe", "pipe", "pipe"];
  },
): ChildProcess {
  const child = spawn(command, args, {
    cwd: options.cwd,
    // Never inherit the Gateway environment: only allowlisted toolchain variables are passed.
    env: buildChildEnv(options.env ?? process.env),
    stdio: options.stdio,
    // No shell: command and args are passed as an argv array, so nothing is interpolated.
    shell: false,
    // Own process group so a timeout or shutdown can kill grandchildren.
    detached: true,
    windowsHide: true,
  });
  trackChild(child);
  return child;
}

function killTrackedSync(): void {
  for (const child of children) {
    killProcessGroup(child);
  }
}

process.on("exit", killTrackedSync);

export type CommandResult = {
  command: string[];
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  aborted: boolean;
  spawnError: string | null;
  spawnCode: string | null;
  elapsedMs: number;
};

export async function runCommand(options: {
  command: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  maxOutputBytes: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
}): Promise<CommandResult> {
  const started = performance.now();
  const command = [options.command, ...options.args];
  const empty = (patch: Partial<CommandResult>): CommandResult => ({
    command,
    exitCode: null,
    signal: null,
    stdout: "",
    stderr: "",
    truncated: false,
    timedOut: false,
    aborted: false,
    spawnError: null,
    spawnCode: null,
    elapsedMs: Math.round(performance.now() - started),
    ...patch,
  });

  return await new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawnTracked(options.command, options.args, {
        cwd: options.cwd,
        stdio: ["ignore", "pipe", "pipe"],
        ...(options.env ? { env: options.env } : {}),
      });
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      resolve(
        empty({
          spawnError: err.message,
          spawnCode: err.code ?? "SPAWN_ERROR",
        }),
      );
      return;
    }

    let settled = false;
    let timedOut = false;
    let aborted = false;
    let truncated = false;
    let total = 0;
    let spawnError: string | null = null;
    let spawnCode: string | null = null;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];

    const finish = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      clearTimeout(watchdog);
      options.signal?.removeEventListener("abort", onAbort);
      resolve(
        empty({
          exitCode,
          signal,
          stdout: Buffer.concat(stdout).toString("utf8"),
          stderr: Buffer.concat(stderr).toString("utf8"),
          truncated,
          timedOut,
          aborted,
          spawnError,
          spawnCode,
        }),
      );
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child);
    }, options.timeoutMs);
    const watchdog = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child);
      finish(null, "SIGKILL");
    }, options.timeoutMs + 2_000);

    const onAbort = (): void => {
      aborted = true;
      killProcessGroup(child);
    };
    if (options.signal?.aborted) {
      onAbort();
    } else {
      options.signal?.addEventListener("abort", onAbort, { once: true });
    }

    const take = (chunks: Buffer[], buf: Buffer): void => {
      if (truncated) {
        return;
      }
      const room = options.maxOutputBytes - total;
      if (buf.length > room) {
        if (room > 0) {
          chunks.push(buf.subarray(0, room));
        }
        total = options.maxOutputBytes;
        truncated = true;
        killProcessGroup(child);
        return;
      }
      chunks.push(buf);
      total += buf.length;
    };

    child.stdout?.on("data", (buf: Buffer) => {
      take(stdout, buf);
    });
    child.stderr?.on("data", (buf: Buffer) => {
      take(stderr, buf);
    });
    child.once("error", (error: NodeJS.ErrnoException) => {
      spawnError = error.message;
      spawnCode = error.code ?? "SPAWN_ERROR";
      finish(null, null);
    });
    child.once("exit", (code, signal) => {
      finish(code, signal);
    });
  });
}

export function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findExecutable(name: string, override: string | null): string | null {
  if (override) {
    return isExecutable(override) ? override : null;
  }
  const pathEnv = process.env.PATH ?? "";
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
  const candidates: string[] = [];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (dir) {
      candidates.push(path.join(dir, name));
    }
  }
  if (home) {
    candidates.push(path.join(home, ".elan", "bin", name));
  }
  for (const candidate of candidates) {
    if (isExecutable(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function previewText(text: string, max = 2_000): string {
  if (text.length <= max) {
    return text;
  }
  return `${text.slice(0, max)}\n…[truncated]`;
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
