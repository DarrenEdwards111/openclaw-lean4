import { describe, expect, it } from "vitest";
import { encodeFrame, LspFrameDecoder } from "../src/lsp/framing.js";

describe("LSP framing", () => {
  it("round-trips one JSON-RPC message", () => {
    const decoder = new LspFrameDecoder(1_000_000);
    const message = { jsonrpc: "2.0", id: 1, result: { goals: ["⊢ True"] } };
    expect(decoder.push(encodeFrame(message))).toEqual([message]);
    expect(decoder.push(Buffer.alloc(0))).toEqual([]);
  });

  it("reassembles a frame split into single bytes", () => {
    const decoder = new LspFrameDecoder(1_000_000);
    const frame = encodeFrame({ id: 7, method: "$/lean/plainGoal" });
    const received: unknown[] = [];
    for (const byte of frame) {
      received.push(...decoder.push(Buffer.from([byte])));
    }
    expect(received).toEqual([{ id: 7, method: "$/lean/plainGoal" }]);
  });

  it("decodes two frames delivered in one chunk", () => {
    const decoder = new LspFrameDecoder(1_000_000);
    const first = { jsonrpc: "2.0", method: "initialized" };
    const second = { jsonrpc: "2.0", id: 2, result: null };
    const chunk = Buffer.concat([encodeFrame(first), encodeFrame(second)]);
    expect(decoder.push(chunk)).toEqual([first, second]);
  });

  it("rejects a content length above the configured maximum", () => {
    const decoder = new LspFrameDecoder(32);
    const header = Buffer.from("Content-Length: 33\r\n\r\n", "ascii");
    expect(() => decoder.push(header)).toThrow(/frame length/i);
  });
});
