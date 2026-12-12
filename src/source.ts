import { readFileSync, statSync } from "node:fs";
import { WorkspaceError } from "./paths.js";

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function readSourceFile(file: string, maxBytes: number): string {
  let info;
  try {
    info = statSync(file);
  } catch {
    throw new WorkspaceError("invalid_argument", `File does not exist: ${file}`);
  }
  if (!info.isFile()) {
    throw new WorkspaceError("invalid_argument", `Path is not a file: ${file}`);
  }
  if (info.size > maxBytes) {
    throw new WorkspaceError("invalid_argument", `File exceeds the ${maxBytes} byte limit: ${file}`);
  }
  try {
    return stripBom(readFileSync(file, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : "unreadable file";
    throw new WorkspaceError("invalid_argument", `Could not read ${file}: ${message}`);
  }
}

export function lineCount(text: string): number {
  if (text.length === 0) {
    return 1;
  }
  return text.split(/\r?\n/).length;
}

export function resolveEditorPosition(
  text: string,
  line: number,
  column: number | undefined,
  mode: "goal" | "term" | "hover",
): { line: number; column: number } {
  if (!Number.isInteger(line) || line < 1) {
    throw new WorkspaceError("invalid_argument", "line must be a 1-based integer.");
  }
  const lines = text.split(/\r?\n/);
  const limit = Math.max(lines.length, 1);
  if (line > limit) {
    throw new WorkspaceError("invalid_argument", `line ${line} is past the end of the file (${limit}).`);
  }
  if (column === undefined) {
    if (mode === "hover") {
      throw new WorkspaceError("invalid_argument", "hover mode requires a 1-based column on the identifier.");
    }
    const textLine = lines[line - 1] ?? "";
    return { line, column: textLine.length + 1 };
  }
  if (!Number.isInteger(column) || column < 1) {
    throw new WorkspaceError("invalid_argument", "column must be a 1-based integer.");
  }
  return { line, column };
}
