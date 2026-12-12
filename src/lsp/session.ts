import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnTracked } from "../process.js";
import { LspClient, LspError } from "./client.js";
import {
  parseFileProgress,
  parseHover,
  parsePlainGoal,
  parsePlainTermGoal,
  parsePublishDiagnostics,
  type LspDiagnostic,
} from "./parse.js";

const MAX_SESSIONS = 2;

export type GoalMode = "goal" | "term" | "hover";

export type GoalQuery = {
  workspace: string;
  command: string;
  args: string[];
  file: string;
  text: string;
  line: number;
  column: number;
  mode: GoalMode;
  timeoutMs: number;
  idleMs: number;
  maxLifetimeMs: number;
  maxBodyBytes: number;
  maxDiagnostics: number;
  signal?: AbortSignal;
};

export type GoalSnapshot = {
  goals: string[];
  rendered: string;
  termGoal: string | null;
  hover: string | null;
  diagnostics: LspDiagnostic[];
  fileProcessing: boolean;
  sessionReused: boolean;
};

class Mutex {
  private tail: Promise<void> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

function sameFileUri(left: string, right: string): boolean {
  if (left === right) {
    return true;
  }
  try {
    return fileURLToPath(left) === fileURLToPath(right);
  } catch {
    return false;
  }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new LspError("aborted", "The tool call was aborted."));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

class LeanServerSession {
  private readonly mutex = new Mutex();
  private readonly client: LspClient;
  private readonly docs = new Map<string, { version: number; text: string }>();
  private readonly diagnostics = new Map<string, LspDiagnostic[]>();
  private readonly progress = new Map<string, number>();
  private started = false;
  private closed: Promise<void> | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private readonly lifeTimer: NodeJS.Timeout;
  private touchedAt = Date.now();

  constructor(
    private readonly key: string,
    command: string,
    args: string[],
    private readonly workspace: string,
    private readonly timeoutMs: number,
    private readonly idleMs: number,
    maxLifetimeMs: number,
    maxBodyBytes: number,
  ) {
    const child = spawnTracked(command, args, {
      cwd: workspace,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.client = new LspClient(child, maxBodyBytes, (method, params) => {
      this.touchedAt = Date.now();
      if (method === "textDocument/publishDiagnostics") {
        const parsed = parsePublishDiagnostics(params);
        if (parsed) {
          this.diagnostics.set(parsed.uri, parsed.diagnostics);
        }
      } else if (method === "$/lean/fileProgress") {
        const parsed = parseFileProgress(params);
        if (parsed) {
          this.progress.set(parsed.uri, parsed.processing);
        }
      }
    });
    this.lifeTimer = setTimeout(() => {
      void this.close();
    }, maxLifetimeMs);
  }

  get isClosed(): boolean {
    return this.closed !== null;
  }

  query(input: GoalQuery): Promise<Omit<GoalSnapshot, "sessionReused">> {
    if (this.closed) {
      return Promise.reject(new LspError("lsp_failed", "The Lean language server session is closed."));
    }
    this.disarmIdle();
    return this.mutex
      .run(async () => {
        if (this.closed) {
          throw new LspError("lsp_failed", "The Lean language server session is closed.");
        }
        await this.ensureStarted(input.signal);
        return await this.perform(input);
      })
      .finally(() => {
        if (!this.closed) {
          this.armIdle();
        }
      });
  }

  close(): Promise<void> {
    if (this.closed) {
      return this.closed;
    }
    this.disarmIdle();
    clearTimeout(this.lifeTimer);
    sessions.delete(this.key);
    this.closed = this.client.shutdown();
    return this.closed;
  }

  private async ensureStarted(signal?: AbortSignal): Promise<void> {
    if (this.started) {
      return;
    }
    const rootUri = pathToFileURL(this.workspace).href;
    await this.client.request(
      "initialize",
      {
        processId: process.pid,
        rootUri,
        capabilities: {
          textDocument: {
            hover: { contentFormat: ["plaintext", "markdown"] },
            publishDiagnostics: {},
          },
          window: { workDoneProgress: true },
        },
        initializationOptions: { editDelay: 0, hasWidgets: false },
        workspaceFolders: [{ uri: rootUri, name: "workspace" }],
      },
      this.timeoutMs,
      signal,
    );
    this.client.notify("initialized", {});
    this.started = true;
  }

  private async perform(input: GoalQuery): Promise<Omit<GoalSnapshot, "sessionReused">> {
    const uri = pathToFileURL(input.file).href;
    this.openOrChange(uri, input.text);
    const fileProcessing = await this.waitUntilReady(uri, Math.min(input.timeoutMs, 8_000), input.signal);
    const position = { line: input.line - 1, character: input.column - 1 };
    const params = { textDocument: { uri }, position };
    let goals: string[] = [];
    let rendered = "";
    let termGoal: string | null = null;
    let hover: string | null = null;
    if (input.mode === "goal") {
      const result = parsePlainGoal(
        await this.client.request("$/lean/plainGoal", params, input.timeoutMs, input.signal),
      );
      goals = result.goals;
      rendered = result.rendered;
    } else if (input.mode === "term") {
      termGoal = parsePlainTermGoal(
        await this.client.request("$/lean/plainTermGoal", params, input.timeoutMs, input.signal),
      );
    } else {
      hover = parseHover(
        await this.client.request("textDocument/hover", params, input.timeoutMs, input.signal),
      );
    }
    return {
      goals,
      rendered,
      termGoal,
      hover,
      diagnostics: this.diagnosticsFor(uri).slice(0, input.maxDiagnostics),
      fileProcessing,
    };
  }

  private openOrChange(uri: string, text: string): void {
    const existing = this.docs.get(uri);
    if (!existing) {
      this.docs.set(uri, { version: 1, text });
      this.client.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "lean4", version: 1, text },
      });
      return;
    }
    if (existing.text === text) {
      return;
    }
    existing.version += 1;
    existing.text = text;
    this.client.notify("textDocument/didChange", {
      textDocument: { uri, version: existing.version },
      contentChanges: [{ text }],
    });
    this.progress.delete(uri);
  }

  private async waitUntilReady(uri: string, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (signal?.aborted) {
        throw new LspError("aborted", "The tool call was aborted.");
      }
      const progress = this.lookup(this.progress, uri);
      if (progress === 0) {
        return false;
      }
      const knownDiagnostics = this.lookup(this.diagnostics, uri);
      if (knownDiagnostics && Date.now() - this.touchedAt > 250 && Date.now() - started > 250) {
        return (progress ?? 0) > 0;
      }
      await delay(40, signal);
    }
    return this.lookup(this.progress, uri) !== 0;
  }

  private diagnosticsFor(uri: string): LspDiagnostic[] {
    return this.lookup(this.diagnostics, uri) ?? [];
  }

  private lookup<T>(map: Map<string, T>, uri: string): T | undefined {
    const direct = map.get(uri);
    if (direct !== undefined) {
      return direct;
    }
    for (const [key, value] of map) {
      if (sameFileUri(key, uri)) {
        return value;
      }
    }
    return undefined;
  }

  private armIdle(): void {
    this.disarmIdle();
    this.idleTimer = setTimeout(() => {
      void this.close();
    }, this.idleMs);
  }

  private disarmIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }
}

const sessions = new Map<string, LeanServerSession>();

async function makeRoom(): Promise<void> {
  while (sessions.size >= MAX_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (!oldest) {
      return;
    }
    const session = sessions.get(oldest);
    sessions.delete(oldest);
    await session?.close();
  }
}

export async function queryLeanServer(input: GoalQuery): Promise<GoalSnapshot> {
  const key = `${input.workspace}\0${input.command}\0${input.args.join("\0")}`;
  let session = sessions.get(key);
  if (session?.isClosed) {
    sessions.delete(key);
    session = undefined;
  }
  const sessionReused = Boolean(session);
  if (!session) {
    await makeRoom();
    session = new LeanServerSession(
      key,
      input.command,
      input.args,
      input.workspace,
      input.timeoutMs,
      input.idleMs,
      input.maxLifetimeMs,
      input.maxBodyBytes,
    );
    sessions.set(key, session);
  }
  try {
    const snapshot = await session.query(input);
    return { ...snapshot, sessionReused };
  } catch (error) {
    await session.close();
    throw error;
  }
}

export async function closeAllSessions(): Promise<void> {
  const current = [...sessions.values()];
  sessions.clear();
  await Promise.all(current.map((session) => session.close()));
}

export function activeSessionCount(): number {
  return [...sessions.values()].filter((session) => !session.isClosed).length;
}
