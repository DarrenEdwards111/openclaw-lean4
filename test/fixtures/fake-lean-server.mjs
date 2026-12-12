let buffer = Buffer.alloc(0);

function send(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
  process.stdout.write(Buffer.concat([header, body]));
}

function handle(message) {
  const hasId = Object.prototype.hasOwnProperty.call(message, "id") && message.id != null;
  if (message.method === "initialize" && hasId) {
    send({ jsonrpc: "2.0", id: message.id, result: { capabilities: {} } });
    return;
  }
  if (message.method === "shutdown" && hasId) {
    send({ jsonrpc: "2.0", id: message.id, result: null });
    return;
  }
  if (message.method === "exit") {
    process.exit(0);
  }
  if (message.method === "initialized" || message.method === "textDocument/didChange") {
    return;
  }
  if (message.method === "textDocument/didOpen") {
    const uri = message.params?.textDocument?.uri;
    send({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: {
        uri,
        diagnostics: [
          {
            range: { start: { line: 0, character: 1 }, end: { line: 0, character: 6 } },
            severity: 2,
            message: "declaration uses 'sorry'",
          },
        ],
      },
    });
    send({
      jsonrpc: "2.0",
      method: "$/lean/fileProgress",
      params: { textDocument: { uri }, processing: [] },
    });
    return;
  }
  if (message.method === "$/lean/plainGoal" && hasId) {
    const position = message.params?.position ?? { line: 0, character: 0 };
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        rendered: "⊢ True",
        goals: [`goal at ${position.line}:${position.character}`],
      },
    });
    return;
  }
  if (message.method === "$/lean/plainTermGoal" && hasId) {
    send({ jsonrpc: "2.0", id: message.id, result: { goal: "⊢ True" } });
    return;
  }
  if (message.method === "textDocument/hover" && hasId) {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: { contents: { kind: "plaintext", value: "True : Prop" } },
    });
    return;
  }
  if (hasId && typeof message.method === "string") {
    send({ jsonrpc: "2.0", id: message.id, result: null });
  }
}

function pump() {
  while (buffer.length > 0) {
    const crlf = buffer.indexOf("\r\n\r\n");
    const lf = buffer.indexOf("\n\n");
    let index = -1;
    let separator = 4;
    if (crlf >= 0 && (lf < 0 || crlf <= lf)) {
      index = crlf;
      separator = 4;
    } else if (lf >= 0) {
      index = lf;
      separator = 2;
    } else {
      return;
    }
    const header = buffer.subarray(0, index).toString("ascii");
    const match = /content-length:\s*(\d+)/i.exec(header);
    if (!match) {
      process.exit(2);
    }
    const length = Number(match[1]);
    const start = index + separator;
    if (buffer.length < start + length) {
      return;
    }
    const body = buffer.subarray(start, start + length).toString("utf8");
    buffer = buffer.subarray(start + length);
    handle(JSON.parse(body));
  }
}

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  pump();
});
