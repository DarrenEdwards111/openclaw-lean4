import { lspSeverity, type DiagnosticSeverity } from "../diagnostics.js";

export type LspDiagnostic = {
  severity: DiagnosticSeverity;
  line: number | null;
  column: number | null;
  file: string | null;
  message: string;
};

function textOf(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => textOf(item)).filter((item) => item.length > 0).join("\n");
  }
  if (value && typeof value === "object") {
    const record = value as { value?: unknown; language?: unknown };
    if (typeof record.value === "string") {
      return record.value;
    }
  }
  return "";
}

export function parsePlainGoal(result: unknown): { goals: string[]; rendered: string } {
  if (!result || typeof result !== "object") {
    return { goals: [], rendered: "" };
  }
  const record = result as { goals?: unknown; rendered?: unknown };
  const goals = Array.isArray(record.goals)
    ? record.goals.filter((goal): goal is string => typeof goal === "string")
    : [];
  const rendered = typeof record.rendered === "string" ? record.rendered : goals.join("\n\n");
  return { goals, rendered };
}

export function parsePlainTermGoal(result: unknown): string | null {
  if (!result || typeof result !== "object") {
    return null;
  }
  const goal = (result as { goal?: unknown }).goal;
  return typeof goal === "string" ? goal : null;
}

export function parseHover(result: unknown): string | null {
  if (!result || typeof result !== "object") {
    return null;
  }
  const contents = (result as { contents?: unknown }).contents;
  const text = textOf(contents).trim();
  return text.length > 0 ? text : null;
}

export function parsePublishDiagnostics(params: unknown): { uri: string; diagnostics: LspDiagnostic[] } | null {
  if (!params || typeof params !== "object") {
    return null;
  }
  const record = params as { uri?: unknown; diagnostics?: unknown };
  if (typeof record.uri !== "string" || !Array.isArray(record.diagnostics)) {
    return null;
  }
  const uri = record.uri;
  return {
    uri,
    diagnostics: record.diagnostics.map((item) => {
      const diagnostic = item as {
        severity?: unknown;
        message?: unknown;
        range?: { start?: { line?: unknown; character?: unknown } };
      };
      const line = diagnostic.range?.start?.line;
      const character = diagnostic.range?.start?.character;
      return {
        severity: lspSeverity(diagnostic.severity),
        line: typeof line === "number" ? line + 1 : null,
        column: typeof character === "number" ? character + 1 : null,
        file: uri,
        message: typeof diagnostic.message === "string" ? diagnostic.message : "",
      };
    }),
  };
}

export function parseFileProgress(params: unknown): { uri: string; processing: number } | null {
  if (!params || typeof params !== "object") {
    return null;
  }
  const record = params as {
    uri?: unknown;
    textDocument?: { uri?: unknown };
    processing?: unknown;
  };
  const uri =
    typeof record.textDocument?.uri === "string"
      ? record.textDocument.uri
      : typeof record.uri === "string"
        ? record.uri
        : null;
  if (!uri) {
    return null;
  }
  const processing = Array.isArray(record.processing) ? record.processing.length : 0;
  return { uri, processing };
}
