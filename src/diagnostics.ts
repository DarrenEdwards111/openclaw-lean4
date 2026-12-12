export type DiagnosticSeverity = "error" | "warning" | "information" | "hint";

export type LeanDiagnostic = {
  severity: DiagnosticSeverity;
  line: number | null;
  column: number | null;
  file: string | null;
  message: string;
};

const SEVERITY = "(error|warning|information|info|hint)";
const CODE = "(?:\\([^)\\n]*\\))?";
const LOCATED = new RegExp(`^(.*?):(\\d+):(\\d+):\\s*${SEVERITY}${CODE}:\\s?(.*)$`, "i");
const PREFIXED = new RegExp(`^${SEVERITY}${CODE}:\\s+(.*?):(\\d+):(\\d+):\\s?(.*)$`, "i");
const BARE = new RegExp(`^${SEVERITY}${CODE}:\\s?(.*)$`, "i");

function severityOf(value: string): DiagnosticSeverity {
  const normalized = value.toLowerCase();
  if (normalized === "error") {
    return "error";
  }
  if (normalized === "warning") {
    return "warning";
  }
  if (normalized === "hint") {
    return "hint";
  }
  return "information";
}

function pushMessage(current: LeanDiagnostic | null, line: string): void {
  if (!current) {
    return;
  }
  current.message = current.message ? `${current.message}\n${line}` : line;
}

export function parseLeanDiagnostics(text: string): LeanDiagnostic[] {
  const diagnostics: LeanDiagnostic[] = [];
  let current: LeanDiagnostic | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+$/, "");
    if (!line) {
      continue;
    }
    const located = LOCATED.exec(line);
    if (located) {
      current = {
        file: located[1] || null,
        line: Number(located[2]),
        column: Number(located[3]),
        severity: severityOf(located[4] ?? "error"),
        message: located[5] ?? "",
      };
      diagnostics.push(current);
      continue;
    }
    const prefixed = PREFIXED.exec(line);
    if (prefixed) {
      current = {
        severity: severityOf(prefixed[1] ?? "error"),
        file: prefixed[2] || null,
        line: Number(prefixed[3]),
        column: Number(prefixed[4]),
        message: prefixed[5] ?? "",
      };
      diagnostics.push(current);
      continue;
    }
    const bare = BARE.exec(line);
    if (bare && !line.includes(":\\") ) {
      current = {
        severity: severityOf(bare[1] ?? "error"),
        file: null,
        line: null,
        column: null,
        message: bare[2] ?? "",
      };
      diagnostics.push(current);
      continue;
    }
    pushMessage(current, line);
  }
  return diagnostics;
}

export function countSeverities(diagnostics: readonly LeanDiagnostic[]): {
  errorCount: number;
  warningCount: number;
} {
  let errorCount = 0;
  let warningCount = 0;
  for (const diagnostic of diagnostics) {
    if (diagnostic.severity === "error") {
      errorCount += 1;
    } else if (diagnostic.severity === "warning") {
      warningCount += 1;
    }
  }
  return { errorCount, warningCount };
}

export function limitDiagnostics(
  diagnostics: LeanDiagnostic[],
  max: number,
): { diagnostics: LeanDiagnostic[]; truncated: boolean } {
  if (diagnostics.length <= max) {
    return { diagnostics, truncated: false };
  }
  return { diagnostics: diagnostics.slice(0, max), truncated: true };
}

export function lspSeverity(value: unknown): DiagnosticSeverity {
  if (value === 1) {
    return "error";
  }
  if (value === 2) {
    return "warning";
  }
  if (value === 4) {
    return "hint";
  }
  return "information";
}
