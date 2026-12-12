import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

export class WorkspaceError extends Error {
  readonly code: "path_escape" | "invalid_workspace" | "invalid_argument";

  constructor(code: "path_escape" | "invalid_workspace" | "invalid_argument", message: string) {
    super(message);
    this.name = "WorkspaceError";
    this.code = code;
  }
}

export function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  if (relative === "") {
    return true;
  }
  if (path.isAbsolute(relative)) {
    return false;
  }
  return relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

export function resolveWorkspaceDir(input: string): string {
  if (input.includes("\0")) {
    throw new WorkspaceError("path_escape", "Workspace path contains a null byte.");
  }
  const absolute = path.resolve(input);
  let real: string;
  try {
    real = realpathSync(absolute);
  } catch {
    throw new WorkspaceError("invalid_workspace", `Workspace does not exist: ${absolute}`);
  }
  let info;
  try {
    info = statSync(real);
  } catch {
    throw new WorkspaceError("invalid_workspace", `Workspace does not exist: ${absolute}`);
  }
  if (!info.isDirectory()) {
    throw new WorkspaceError("invalid_workspace", `Workspace is not a directory: ${real}`);
  }
  return real;
}

/**
 * Resolve `file` against a realpath'd workspace and reject traversal, including
 * symlinks whose targets leave the workspace.
 */
export function resolveContained(
  root: string,
  file: string,
  options?: { mustExist?: boolean },
): string {
  if (file.includes("\0")) {
    throw new WorkspaceError("path_escape", "Path contains a null byte.");
  }
  const absolute = path.resolve(root, file);
  if (!isInside(root, absolute)) {
    throw new WorkspaceError("path_escape", `Path escapes the workspace: ${file}`);
  }

  const missing: string[] = [];
  let cursor = absolute;
  while (!existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    missing.push(path.basename(cursor));
    cursor = parent;
  }

  let realBase: string;
  try {
    realBase = realpathSync(cursor);
  } catch {
    throw new WorkspaceError("invalid_argument", `Parent directory does not exist: ${cursor}`);
  }
  if (!isInside(root, realBase)) {
    throw new WorkspaceError("path_escape", `Path escapes the workspace through a symlink: ${file}`);
  }

  const full = missing.length === 0 ? realBase : path.join(realBase, ...missing.reverse());
  if (!isInside(root, full)) {
    throw new WorkspaceError("path_escape", `Path escapes the workspace: ${file}`);
  }
  if (!existsSync(full)) {
    if (options?.mustExist) {
      throw new WorkspaceError("invalid_argument", `File does not exist: ${absolute}`);
    }
    return full;
  }

  const real = realpathSync(full);
  if (!isInside(root, real)) {
    throw new WorkspaceError("path_escape", `Path escapes the workspace through a symlink: ${file}`);
  }
  return real;
}

export function openWorkspace(requested: string | undefined, workspaceRoot: string | null): string {
  const cwd = process.cwd();
  const selected = requested ?? workspaceRoot ?? cwd;
  const workspace = resolveWorkspaceDir(path.resolve(cwd, selected));
  if (workspaceRoot) {
    const root = resolveWorkspaceDir(path.resolve(cwd, workspaceRoot));
    if (!isInside(root, workspace)) {
      throw new WorkspaceError(
        "path_escape",
        "The requested workspace is outside the configured workspaceRoot.",
      );
    }
  }
  return workspace;
}

export function ensureScratch(workspace: string): string {
  const dir = path.join(workspace, ".openclaw-lean4");
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  const real = realpathSync(dir);
  if (!isInside(workspace, real) || !statSync(real).isDirectory()) {
    throw new WorkspaceError("path_escape", "The .openclaw-lean4 scratch directory escapes the workspace.");
  }
  return real;
}
