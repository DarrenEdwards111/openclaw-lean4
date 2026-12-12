import type { ChildProcess } from "node:child_process";
import { LspFrameDecoder, encodeFrame } from "./framing.js";

export class LspError extends Error {
  readonly code: "timeout" | "lsp_failed" | "aborted";

  constructor(code: "timeout" | "lsp_failed" | "aborted", message: string) {
    super(message);
    this.name = "LspError";
    this.code = code;
  }
}

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: LspError) => void;
  timer: NodeJS.Timeout;
  signal?: AbortSignal;
  onAbort?: () => void;
};

type NotificationHandler = (method: string, params: unknown) => void;

export class LspClient {
  private readonly decoder: LspFrameDecoder;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private closed = false;
  private stderr = "";

  constructor(
    private readonly child: ChildProcess,
    maxBodyBytes: number,
    private readonly onNotification: NotificationHandler,
  ) {
    this.decoder = new LspFrameDecoder(maxBodyBytes);
    child.stdout?.on("data", (chunk: Buffer) => {
      this.ingest(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (this.stderr.length < 8_000) {
        this.stderr += chunk.toString("utf8").slice(0, 8_000 - this.stderr.length);
      }
    });
    child.stdout?.on("end", () => {
      this.failAll(new LspError("lsp_failed", this.failureMessage("stdout closed")));
    });
    child.once("exit", () => {
      this.failAll(new LspError("lsp_failed", this.failureMessage("process exited")));
    });
    child.once("error", (error: Error) => {
      this.failAll(new LspError("lsp_failed", error.message));
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  request(method: string, params: unknown, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) {
      return Promise.reject(new LspError("aborted", "The tool call was aborted."));
    }
    if (this.closed) {
      return Promise.reject(new LspError("lsp_failed", "The Lean language server is closed."));
    }
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.rejectPending(id, new LspError("timeout", `Lean language server timed out during ${method}.`));
        this.kill();
      }, timeoutMs);
      const onAbort = (): void => {
        this.rejectPending(id, new LspError("aborted", "The tool call was aborted."));
        this.kill();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, { resolve, reject, timer, signal, onAbort });
      try {
        this.send({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        this.rejectPending(
          id,
          error instanceof LspError ? error : new LspError("lsp_failed", "Failed to write to the Lean language server."),
        );
      }
    });
  }

  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  async shutdown(): Promise<void> {
    if (this.closed) {
      return;
    }
    try {
      await this.request("shutdown", null, 2_000);
    } catch {
      // The server may already be gone. The kill below is authoritative.
    }
    try {
      this.notify("exit", null);
    } catch {
      // stdin can close between shutdown and exit.
    }
    await this.waitForExit(2_000);
    this.kill();
  }

  kill(): void {
    this.closed = true;
    if (this.child.pid) {
      try {
        process.kill(-this.child.pid, "SIGKILL");
      } catch {
        try {
          this.child.kill("SIGKILL");
        } catch {
          // Already exited.
        }
      }
    }
    this.failAll(new LspError("lsp_failed", "The Lean language server was stopped."));
  }

  private failureMessage(event: string): string {
    const detail = this.stderr.trim();
    return detail
      ? `Lean language server ${event}: ${detail.slice(0, 500)}`
      : `Lean language server ${event}.`;
  }

  private send(message: unknown): void {
    if (this.closed || !this.child.stdin?.writable) {
      throw new LspError("lsp_failed", "Lean language server stdin is closed.");
    }
    this.child.stdin.write(encodeFrame(message));
  }

  private ingest(chunk: Buffer): void {
    let messages: unknown[];
    try {
      messages = this.decoder.push(chunk);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Invalid LSP frame.";
      this.failAll(new LspError("lsp_failed", message));
      this.kill();
      return;
    }
    for (const message of messages) {
      this.dispatch(message);
    }
  }

  private dispatch(message: unknown): void {
    if (!message || typeof message !== "object") {
      return;
    }
    const record = message as { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown };
    const hasId = record.id !== undefined && record.id !== null;
    if (typeof record.method === "string" && hasId) {
      try {
        this.send({ jsonrpc: "2.0", id: record.id, result: replyToServer(record.method, record.params) });
      } catch {
        // A stopped server cannot receive the reply.
      }
      return;
    }
    if (typeof record.method === "string") {
      this.onNotification(record.method, record.params);
      return;
    }
    if (!hasId) {
      return;
    }
    const id = typeof record.id === "number" ? record.id : Number(record.id);
    const pending = this.pending.get(id);
    if (!pending) {
      return;
    }
    this.clearPending(id, pending);
    if (record.error && typeof record.error === "object") {
      const rpc = record.error as { message?: unknown };
      pending.reject(
        new LspError(
          "lsp_failed",
          typeof rpc.message === "string" ? rpc.message : "Lean language server returned an error.",
        ),
      );
      return;
    }
    pending.resolve(record.result);
  }

  private rejectPending(id: number, error: LspError): void {
    const pending = this.pending.get(id);
    if (!pending) {
      return;
    }
    this.clearPending(id, pending);
    pending.reject(error);
  }

  private clearPending(id: number, pending: Pending): void {
    clearTimeout(pending.timer);
    if (pending.signal && pending.onAbort) {
      pending.signal.removeEventListener("abort", pending.onAbort);
    }
    this.pending.delete(id);
  }

  private failAll(error: LspError): void {
    for (const [id, pending] of this.pending) {
      this.clearPending(id, pending);
      pending.reject(error);
    }
  }

  private waitForExit(timeoutMs: number): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        resolve();
      }, timeoutMs);
      this.child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

function replyToServer(method: string, params: unknown): unknown {
  if (method === "workspace/configuration") {
    const items = (params as { items?: unknown } | undefined)?.items;
    return Array.isArray(items) ? items.map(() => null) : [];
  }
  if (method === "window/workDoneProgress/create" || method === "client/registerCapability") {
    return null;
  }
  return null;
}
