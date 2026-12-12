export function encodeFrame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
  return Buffer.concat([header, body]);
}

function headerEnd(buffer: Buffer): { index: number; separator: number } | null {
  const crlf = buffer.indexOf("\r\n\r\n");
  const lf = buffer.indexOf("\n\n");
  if (crlf < 0 && lf < 0) {
    return null;
  }
  if (crlf >= 0 && (lf < 0 || crlf < lf)) {
    return { index: crlf, separator: 4 };
  }
  return { index: lf, separator: 2 };
}

export class LspFrameDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  constructor(private readonly maxBodyBytes: number) {}

  push(chunk: Buffer): unknown[] {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const messages: unknown[] = [];
    while (this.buffer.length > 0) {
      const header = headerEnd(this.buffer);
      if (!header) {
        if (this.buffer.length > 65_536) {
          throw new Error("LSP header exceeded 64 KiB.");
        }
        break;
      }
      const headerText = this.buffer.subarray(0, header.index).toString("ascii");
      const match = /content-length:\s*(\d+)/i.exec(headerText);
      if (!match?.[1]) {
        throw new Error("LSP frame is missing Content-Length.");
      }
      const length = Number(match[1]);
      if (!Number.isInteger(length) || length < 0 || length > this.maxBodyBytes) {
        throw new Error(`LSP frame length ${length} is outside the allowed range.`);
      }
      const start = header.index + header.separator;
      if (this.buffer.length < start + length) {
        break;
      }
      const body = this.buffer.subarray(start, start + length).toString("utf8");
      this.buffer = this.buffer.subarray(start + length);
      messages.push(JSON.parse(body) as unknown);
    }
    return messages;
  }
}
