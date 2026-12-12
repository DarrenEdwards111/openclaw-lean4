import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assertLeanNames, axiomQueries, judgeTheorem, parseAxiomOutput } from "./axioms.js";
import { capTimeout, LEAN_NAME, type ResolvedConfig } from "./config.js";
import { countSeverities, limitDiagnostics, parseLeanDiagnostics, type LeanDiagnostic } from "./diagnostics.js";
import { LspError } from "./lsp/client.js";
import { closeAllSessions, queryLeanServer, type GoalMode } from "./lsp/session.js";
import { ensureScratch, openWorkspace, resolveContained, WorkspaceError } from "./paths.js";
import { previewText, runCommand, type CommandResult } from "./process.js";
import type { AuditResult, CheckResult, EnvStatusResult, GoalsResult } from "./schemas.js";
import { scanLeanSource, type LeanDeclaration, type ProofHole } from "./scan.js";
import { lineCount, readSourceFile, resolveEditorPosition, stripBom } from "./source.js";
import { inspectToolchain, leanRunner, leanServer } from "./toolchain.js";

export { closeAllSessions };

type CheckParams = { workspace?: string; file?: string; snippet?: string; timeoutMs?: number };
type GoalParams = {
  workspace?: string;
  file?: string;
  line?: number;
  column?: number;
  mode?: GoalMode;
  content?: string;
  timeoutMs?: number;
};
type AuditParams = { workspace?: string; file?: string; theorems?: string[]; timeoutMs?: number };
type EnvParams = { workspace?: string };

function elapsed(started: number): number {
  return Math.max(0, Math.round(performance.now() - started));
}

function viewProcess(result: CommandResult) {
  return {
    command: result.command,
    exitCode: result.exitCode,
    signal: result.signal,
    truncated: result.truncated,
    stdoutPreview: previewText(result.stdout),
    stderrPreview: previewText(result.stderr),
  };
}

function blankCheck(workspace: string, timeoutMs: number, started: number, patch: Partial<CheckResult>): CheckResult {
  return {
    ok: false,
    code: "internal",
    message: "Lean check failed.",
    elapsedMs: elapsed(started),
    timedOut: false,
    timeoutMs,
    succeeded: false,
    errorCount: 0,
    warningCount: 0,
    diagnosticsTruncated: false,
    workspace,
    file: null,
    mode: "none",
    process: null,
    diagnostics: [],
    ...patch,
  };
}

function blankGoals(
  workspace: string,
  timeoutMs: number,
  started: number,
  mode: GoalMode,
  patch: Partial<GoalsResult>,
): GoalsResult {
  return {
    ok: false,
    code: "internal",
    message: "Lean goal query failed.",
    elapsedMs: elapsed(started),
    timedOut: false,
    timeoutMs,
    workspace,
    file: null,
    mode,
    position: { line: 0, column: 0 },
    goals: [],
    rendered: "",
    termGoal: null,
    hover: null,
    fileProcessing: false,
    sessionReused: false,
    diagnosticsTruncated: false,
    diagnostics: [],
    ...patch,
  };
}

function blankAudit(workspace: string, timeoutMs: number, started: number, patch: Partial<AuditResult>): AuditResult {
  return {
    ok: false,
    code: "internal",
    message: "Lean audit failed.",
    elapsedMs: elapsed(started),
    timedOut: false,
    timeoutMs,
    verified: false,
    succeeded: false,
    scope: "file",
    workspace,
    file: null,
    standardAxioms: [],
    holes: [],
    holesInScope: [],
    theorems: [],
    coverage: { discovered: 0, audited: 0, unsupported: [], missing: [] },
    errorCount: 0,
    warningCount: 0,
    diagnosticsTruncated: false,
    process: null,
    diagnostics: [],
    ...patch,
  };
}

function fromWorkspaceError<T>(error: WorkspaceError, build: (code: string, message: string) => T): T {
  return build(error.code, error.message);
}

export async function leanEnvStatus(params: EnvParams, config: ResolvedConfig): Promise<EnvStatusResult> {
  const started = performance.now();
  const timeoutMs = config.commandTimeoutMs;
  try {
    const workspace = openWorkspace(params.workspace, config.workspaceRoot);
    const report = await inspectToolchain(workspace, config);
    const errorNotes = report.notes.filter((note) => note.severity === "error");
    return {
      ok: report.ok,
      code: report.ok ? "ready" : errorNotes.length > 0 ? "toolchain_missing" : "degraded",
      message: report.ok
        ? `Lean ${report.tools.lean.version ?? "unknown"} is available${report.lake.lakeProject ? " in a Lake project" : ""}.`
        : (errorNotes[0]?.message ?? "The Lean toolchain needs attention."),
      elapsedMs: elapsed(started),
      timedOut: false,
      timeoutMs,
      workspace,
      lakeProject: report.lake.lakeProject,
      lakefile: report.lake.lakefile,
      manifestPresent: report.lake.manifest,
      toolchain: report.toolchain,
      tools: report.tools,
      notes: report.notes,
    };
  } catch (error) {
    if (error instanceof WorkspaceError) {
      return {
        ok: false,
        code: error.code,
        message: error.message,
        elapsedMs: elapsed(started),
        timedOut: false,
        timeoutMs,
        workspace: params.workspace ?? config.workspaceRoot ?? process.cwd(),
        lakeProject: false,
        lakefile: null,
        manifestPresent: false,
        toolchain: { present: false, path: "", value: null, version: null },
        tools: {
          elan: { name: "elan", available: false, path: null, version: null },
          lean: { name: "lean", available: false, path: null, version: null },
          lake: { name: "lake", available: false, path: null, version: null },
        },
        notes: [{ severity: "error", code: error.code, message: error.message, action: "Pass a workspace directory that exists inside workspaceRoot." }],
      };
    }
    return {
      ok: false,
      code: "internal",
      message: error instanceof Error ? error.message : "Environment probe failed.",
      elapsedMs: elapsed(started),
      timedOut: false,
      timeoutMs,
      workspace: params.workspace ?? "",
      lakeProject: false,
      lakefile: null,
      manifestPresent: false,
      toolchain: { present: false, path: "", value: null, version: null },
      tools: {
        elan: { name: "elan", available: false, path: null, version: null },
        lean: { name: "lean", available: false, path: null, version: null },
        lake: { name: "lake", available: false, path: null, version: null },
      },
      notes: [],
    };
  }
}

async function executeLean(
  workspace: string,
  file: string,
  config: ResolvedConfig,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ mode: "lake" | "lean"; result: CommandResult } | null> {
  const runner = leanRunner(workspace, file, config);
  if (!runner) {
    return null;
  }
  const result = await runCaptured(runner.command, runner.args, workspace, timeoutMs, config.maxOutputBytes, signal);
  return { mode: runner.mode, result };
}

async function runCaptured(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  maxOutputBytes: number,
  signal?: AbortSignal,
): Promise<CommandResult> {
  return await runCommand({
    command,
    args,
    cwd,
    timeoutMs,
    maxOutputBytes,
    ...(signal ? { signal } : {}),
  });
}

function diagnosticsFrom(result: CommandResult, max: number, file: string | null): {
  diagnostics: LeanDiagnostic[];
  truncated: boolean;
  errorCount: number;
  warningCount: number;
} {
  const parsed = parseLeanDiagnostics(`${result.stdout}\n${result.stderr}`).map((diagnostic) => ({
    ...diagnostic,
    file: diagnostic.file ?? file,
  }));
  const limited = limitDiagnostics(parsed, max);
  const counts = countSeverities(limited.diagnostics);
  return { ...counts, diagnostics: limited.diagnostics, truncated: limited.truncated };
}

export async function leanCheck(
  params: CheckParams,
  config: ResolvedConfig,
  signal?: AbortSignal,
): Promise<CheckResult> {
  const started = performance.now();
  const timeoutMs = capTimeout(params.timeoutMs, config.commandTimeoutMs);
  let workspace = params.workspace ?? config.workspaceRoot ?? process.cwd();
  let scratch: string | null = null;
  try {
    workspace = openWorkspace(params.workspace, config.workspaceRoot);
    if (signal?.aborted) {
      return blankCheck(workspace, timeoutMs, started, { code: "aborted", message: "The tool call was aborted." });
    }
    const hasFile = typeof params.file === "string" && params.file.length > 0;
    const hasSnippet = typeof params.snippet === "string";
    if (hasFile === hasSnippet) {
      return blankCheck(workspace, timeoutMs, started, {
        code: "invalid_argument",
        message: "Pass exactly one of file or snippet.",
      });
    }
    let file: string;
    if (hasSnippet) {
      const snippet = stripBom(params.snippet ?? "");
      if (Buffer.byteLength(snippet) > config.maxFileBytes) {
        return blankCheck(workspace, timeoutMs, started, {
          code: "invalid_argument",
          message: `Snippet exceeds the ${config.maxFileBytes} byte limit.`,
        });
      }
      const root = ensureScratch(workspace);
      scratch = mkdtempSync(path.join(root, "check-"));
      file = resolveContained(workspace, path.join(scratch, "Snippet.lean"));
      writeFileSync(file, snippet, "utf8");
    } else {
      file = resolveContained(workspace, params.file ?? "", { mustExist: true });
      readSourceFile(file, config.maxFileBytes);
    }
    const executed = await executeLean(workspace, file, config, timeoutMs, signal);
    if (!executed) {
      return blankCheck(workspace, timeoutMs, started, {
        code: "toolchain_missing",
        message: "Neither lake nor lean is available. Call lean_env_status for install steps.",
        file,
      });
    }
    const collected = diagnosticsFrom(executed.result, config.maxDiagnostics, file);
    const succeeded =
      executed.result.exitCode === 0 &&
      !executed.result.timedOut &&
      !executed.result.aborted &&
      !executed.result.spawnError &&
      collected.errorCount === 0;
    if (executed.result.aborted) {
      return blankCheck(workspace, timeoutMs, started, {
        code: "aborted",
        message: "The tool call was aborted.",
        file,
        mode: executed.mode,
        process: viewProcess(executed.result),
        diagnostics: collected.diagnostics,
        diagnosticsTruncated: collected.truncated,
        errorCount: collected.errorCount,
        warningCount: collected.warningCount,
      });
    }
    if (executed.result.timedOut) {
      return blankCheck(workspace, timeoutMs, started, {
        code: "timeout",
        message: `lean exceeded ${timeoutMs} ms and was stopped.`,
        timedOut: true,
        file,
        mode: executed.mode,
        process: viewProcess(executed.result),
        diagnostics: collected.diagnostics,
        diagnosticsTruncated: collected.truncated,
        errorCount: collected.errorCount,
        warningCount: collected.warningCount,
      });
    }
    if (executed.result.spawnError) {
      return blankCheck(workspace, timeoutMs, started, {
        code: executed.result.spawnCode === "ENOENT" ? "toolchain_missing" : "spawn_failed",
        message: executed.result.spawnError,
        file,
        mode: executed.mode,
        process: viewProcess(executed.result),
      });
    }
    const status = succeeded ? "Lean accepted the file." : "Lean reported errors.";
    return blankCheck(workspace, timeoutMs, started, {
      ok: true,
      code: "checked",
      message:
        collected.warningCount > 0
          ? `${status} ${collected.warningCount} warning(s) were reported. A sorry warning can still exit 0; run lean_audit before treating the proof as complete.`
          : status,
      succeeded,
      file,
      mode: executed.mode,
      process: viewProcess(executed.result),
      diagnostics: collected.diagnostics,
      diagnosticsTruncated: collected.truncated || executed.result.truncated,
      errorCount: collected.errorCount,
      warningCount: collected.warningCount,
    });
  } catch (error) {
    if (error instanceof WorkspaceError) {
      return fromWorkspaceError(error, (code, message) => blankCheck(workspace, timeoutMs, started, { code, message }));
    }
    return blankCheck(workspace, timeoutMs, started, {
      code: "internal",
      message: error instanceof Error ? error.message : "Lean check failed.",
    });
  } finally {
    if (scratch) {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
}

export async function leanGoals(
  params: GoalParams,
  config: ResolvedConfig,
  signal?: AbortSignal,
): Promise<GoalsResult> {
  const started = performance.now();
  const timeoutMs = capTimeout(params.timeoutMs, config.lspRequestTimeoutMs);
  const mode: GoalMode = params.mode ?? "goal";
  let workspace = params.workspace ?? config.workspaceRoot ?? process.cwd();
  try {
    workspace = openWorkspace(params.workspace, config.workspaceRoot);
    if (!params.file) {
      return blankGoals(workspace, timeoutMs, started, mode, {
        code: "invalid_argument",
        message: "file is required.",
      });
    }
    const file = resolveContained(workspace, params.file, { mustExist: params.content === undefined });
    const text =
      params.content === undefined
        ? readSourceFile(file, config.maxFileBytes)
        : stripBom(params.content);
    if (Buffer.byteLength(text) > config.maxFileBytes) {
      return blankGoals(workspace, timeoutMs, started, mode, {
        code: "invalid_argument",
        message: `Source exceeds the ${config.maxFileBytes} byte limit.`,
        file,
      });
    }
    const position = resolveEditorPosition(text, params.line ?? 0, params.column, mode);
    const server = leanServer(workspace, config);
    if (!server) {
      return blankGoals(workspace, timeoutMs, started, mode, {
        code: "toolchain_missing",
        message: "Neither lake nor lean is available, so the language server cannot start.",
        file,
        position,
      });
    }
    const snapshot = await queryLeanServer({
      workspace,
      command: server.command,
      args: server.args,
      file,
      text,
      line: position.line,
      column: position.column,
      mode,
      timeoutMs,
      idleMs: config.lspIdleShutdownMs,
      maxLifetimeMs: config.lspMaxLifetimeMs,
      maxBodyBytes: Math.min(2_000_000, Math.max(config.maxOutputBytes, 500_000)),
      maxDiagnostics: config.maxDiagnostics,
      signal,
    });
    const noInfo =
      (mode === "goal" && snapshot.goals.length === 0) ||
      (mode === "term" && !snapshot.termGoal) ||
      (mode === "hover" && !snapshot.hover);
    return blankGoals(workspace, timeoutMs, started, mode, {
      ok: true,
      code: noInfo ? "no_goals" : "goals",
      message: snapshot.fileProcessing
        ? "The Lean language server is still processing the file. Query the same position again if the goal is empty."
        : noInfo
          ? "The language server returned no goal or hover at this position. Place the cursor after a tactic, or on an identifier for hover."
          : "Goal state retrieved from the Lean language server.",
      file,
      position,
      goals: snapshot.goals,
      rendered: snapshot.rendered,
      termGoal: snapshot.termGoal,
      hover: snapshot.hover,
      fileProcessing: snapshot.fileProcessing,
      sessionReused: snapshot.sessionReused,
      diagnostics: snapshot.diagnostics,
      diagnosticsTruncated: snapshot.diagnostics.length >= config.maxDiagnostics,
    });
  } catch (error) {
    if (error instanceof WorkspaceError) {
      return fromWorkspaceError(error, (code, message) =>
        blankGoals(workspace, timeoutMs, started, mode, { code, message }),
      );
    }
    if (error instanceof LspError) {
      return blankGoals(workspace, timeoutMs, started, mode, {
        code: error.code === "timeout" ? "timeout" : error.code === "aborted" ? "aborted" : "lsp_failed",
        message: error.message,
        timedOut: error.code === "timeout",
      });
    }
    return blankGoals(workspace, timeoutMs, started, mode, {
      code: "lsp_failed",
      message: error instanceof Error ? error.message : "Lean goal query failed.",
    });
  }
}

function scopedHoles(
  holes: readonly ProofHole[],
  names: readonly string[],
  declarations: readonly LeanDeclaration[],
): { holesInScope: ProofHole[]; missingDeclaration: boolean } {
  const wanted = new Set(names);
  const matched = declarations.filter(
    (declaration) =>
      declaration.kind !== "boundary" &&
      (wanted.has(declaration.qualifiedName) || wanted.has(declaration.name)),
  );
  if (matched.length === 0) {
    return { holesInScope: [...holes], missingDeclaration: true };
  }
  const inScope = holes.filter((hole) =>
    matched.some((declaration) => hole.line >= declaration.line && hole.line < declaration.endLine),
  );
  return { holesInScope: inScope, missingDeclaration: matched.length < names.length };
}

export async function leanAudit(
  params: AuditParams,
  config: ResolvedConfig,
  signal?: AbortSignal,
): Promise<AuditResult> {
  const started = performance.now();
  const timeoutMs = capTimeout(params.timeoutMs, config.commandTimeoutMs);
  let workspace = params.workspace ?? config.workspaceRoot ?? process.cwd();
  let scratch: string | null = null;
  try {
    workspace = openWorkspace(params.workspace, config.workspaceRoot);
    if (!params.file) {
      return blankAudit(workspace, timeoutMs, started, {
        code: "invalid_argument",
        message: "file is required.",
        standardAxioms: config.standardAxioms,
      });
    }
    const file = resolveContained(workspace, params.file, { mustExist: true });
    const source = readSourceFile(file, config.maxFileBytes);
    const scanned = scanLeanSource(source);
    const scope = params.theorems && params.theorems.length > 0 ? "theorems" : "file";
    let names: string[];
    // Declarations the scanner found but whose names cannot be queried safely. They fail the audit.
    let unsupported: string[] = [];
    if (scope === "theorems") {
      try {
        names = assertLeanNames(params.theorems ?? []);
      } catch (error) {
        return blankAudit(workspace, timeoutMs, started, {
          code: "invalid_argument",
          message: error instanceof Error ? error.message : "Invalid theorem name.",
          file,
          scope,
          standardAxioms: config.standardAxioms,
          holes: scanned.holes,
        });
      }
    } else {
      const discovered = scanned.declarations.filter((declaration) => declaration.kind !== "boundary");
      names = discovered
        .filter((declaration) => LEAN_NAME.test(declaration.qualifiedName))
        .map((declaration) => declaration.qualifiedName)
        .filter((name, index, all) => all.indexOf(name) === index);
      unsupported = discovered
        .filter((declaration) => !LEAN_NAME.test(declaration.qualifiedName))
        .map((declaration) => declaration.qualifiedName || `<unnamed ${declaration.kind} at line ${declaration.line}>`)
        .filter((name, index, all) => all.indexOf(name) === index);
    }
    const coverageOf = (audited: number, missing: string[]): AuditResult["coverage"] => ({
      discovered: names.length + unsupported.length,
      audited,
      unsupported,
      missing,
    });
    const holeScope =
      scope === "file"
        ? { holesInScope: scanned.holes, missingDeclaration: false }
        : scopedHoles(scanned.holes, names, scanned.declarations);
    if (names.length === 0) {
      const executed = await executeLean(workspace, file, config, timeoutMs, signal);
      if (!executed) {
        return blankAudit(workspace, timeoutMs, started, {
          code: "toolchain_missing",
          message: "No theorems were found, and neither lake nor lean is available to typecheck the file.",
          file,
          scope,
          standardAxioms: config.standardAxioms,
          holes: scanned.holes,
          holesInScope: holeScope.holesInScope,
        });
      }
      const collected = diagnosticsFrom(executed.result, config.maxDiagnostics, file);
      const typechecked = executed.result.exitCode === 0 && collected.errorCount === 0 && !executed.result.timedOut;
      return blankAudit(workspace, timeoutMs, started, {
        ok: !executed.result.timedOut && !executed.result.spawnError,
        code: executed.result.timedOut ? "timeout" : "no_theorems",
        message:
          unsupported.length > 0
            ? `No auditable theorem names were found, and these declarations could not be queried safely: ${unsupported.join(", ")}. verified is false.`
            : "No theorem or lemma declarations were found. verified is false until a named declaration is audited.",
        coverage: coverageOf(0, []),
        timedOut: executed.result.timedOut,
        verified: false,
        succeeded: typechecked,
        scope,
        file,
        standardAxioms: config.standardAxioms,
        holes: scanned.holes,
        holesInScope: holeScope.holesInScope,
        errorCount: collected.errorCount,
        warningCount: collected.warningCount,
        diagnosticsTruncated: collected.truncated,
        process: viewProcess(executed.result),
        diagnostics: collected.diagnostics,
      });
    }
    let queries: string;
    try {
      queries = axiomQueries(names);
    } catch (error) {
      return blankAudit(workspace, timeoutMs, started, {
        code: "invalid_argument",
        message: error instanceof Error ? error.message : "Invalid theorem name.",
        file,
        scope,
        standardAxioms: config.standardAxioms,
        holes: scanned.holes,
        holesInScope: holeScope.holesInScope,
      });
    }
    const root = ensureScratch(workspace);
    scratch = mkdtempSync(path.join(root, "audit-"));
    const tempFile = resolveContained(workspace, path.join(scratch, "Audit.lean"));
    const originalLines = lineCount(source);
    const body = source.endsWith("\n") ? `${source}\n${queries}\n` : `${source}\n\n${queries}\n`;
    writeFileSync(tempFile, body, "utf8");
    const executed = await executeLean(workspace, tempFile, config, timeoutMs, signal);
    if (!executed) {
      return blankAudit(workspace, timeoutMs, started, {
        code: "toolchain_missing",
        message: "Neither lake nor lean is available. Call lean_env_status for install steps.",
        file,
        scope,
        standardAxioms: config.standardAxioms,
        holes: scanned.holes,
        holesInScope: holeScope.holesInScope,
      });
    }
    if (executed.result.timedOut) {
      return blankAudit(workspace, timeoutMs, started, {
        code: "timeout",
        message: `lean exceeded ${timeoutMs} ms and was stopped.`,
        timedOut: true,
        file,
        scope,
        standardAxioms: config.standardAxioms,
        holes: scanned.holes,
        holesInScope: holeScope.holesInScope,
        process: viewProcess(executed.result),
      });
    }
    if (executed.result.aborted) {
      return blankAudit(workspace, timeoutMs, started, {
        code: "aborted",
        message: "The tool call was aborted.",
        file,
        scope,
        standardAxioms: config.standardAxioms,
        holes: scanned.holes,
        process: viewProcess(executed.result),
      });
    }
    if (executed.result.spawnError) {
      return blankAudit(workspace, timeoutMs, started, {
        code: executed.result.spawnCode === "ENOENT" ? "toolchain_missing" : "spawn_failed",
        message: executed.result.spawnError,
        file,
        scope,
        standardAxioms: config.standardAxioms,
        holes: scanned.holes,
        process: viewProcess(executed.result),
      });
    }
    const parsed = parseAxiomOutput(`${executed.result.stdout}\n${executed.result.stderr}`);
    const standard = new Set(config.standardAxioms);
    const theorems = names.map((name) => judgeTheorem(name, parsed.get(name), standard));
    const collected = diagnosticsFrom(executed.result, config.maxDiagnostics, file);
    const diagnostics = collected.diagnostics.filter(
      (diagnostic) => diagnostic.line === null || diagnostic.line <= originalLines,
    );
    const counts = countSeverities(diagnostics);
    const succeeded = executed.result.exitCode === 0 && !executed.result.truncated;
    const missing = theorems.filter((theorem) => !theorem.found).map((theorem) => theorem.name);
    const coverage = coverageOf(theorems.length - missing.length, missing);
    const verified =
      succeeded &&
      unsupported.length === 0 &&
      missing.length === 0 &&
      counts.errorCount === 0 &&
      holeScope.holesInScope.length === 0 &&
      !holeScope.missingDeclaration &&
      theorems.every((theorem) => theorem.standard);
    const problems: string[] = [];
    if (holeScope.holesInScope.length > 0) {
      problems.push(
        `sorry/admit at ${holeScope.holesInScope.map((hole) => `${hole.line}:${hole.column}`).join(", ")}`,
      );
    }
    const nonstandard = theorems.flatMap((theorem) => theorem.nonstandardAxioms.map((axiom) => `${theorem.name}: ${axiom}`));
    if (nonstandard.length > 0) {
      problems.push(`non-standard axioms ${nonstandard.join(", ")}`);
    }
    if (unsupported.length > 0) {
      problems.push(`declarations not audited (unsupported name): ${unsupported.join(", ")}`);
    }
    if (missing.length > 0) {
      problems.push(`theorems not found: ${missing.join(", ")}`);
    }
    if (!succeeded || counts.errorCount > 0) {
      problems.push("the file did not typecheck");
    }
    return blankAudit(workspace, timeoutMs, started, {
      ok: true,
      code: "audited",
      message: verified
        ? `Audit passed. ${theorems.length} declaration(s) use only standard axioms and contain no sorry or admit.`
        : `Audit failed: ${problems.join("; ") || "verification conditions were not met"}.`,
      verified,
      succeeded,
      scope,
      file,
      standardAxioms: config.standardAxioms,
      holes: scanned.holes,
      holesInScope: holeScope.holesInScope,
      theorems,
      coverage,
      errorCount: counts.errorCount,
      warningCount: counts.warningCount,
      diagnosticsTruncated: collected.truncated || executed.result.truncated,
      process: viewProcess(executed.result),
      diagnostics,
    });
  } catch (error) {
    if (error instanceof WorkspaceError) {
      return fromWorkspaceError(error, (code, message) =>
        blankAudit(workspace, timeoutMs, started, { code, message, standardAxioms: config.standardAxioms }),
      );
    }
    return blankAudit(workspace, timeoutMs, started, {
      code: "internal",
      message: error instanceof Error ? error.message : "Lean audit failed.",
      standardAxioms: config.standardAxioms,
    });
  } finally {
    if (scratch) {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
}
