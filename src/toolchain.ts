import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ResolvedConfig } from "./config.js";
import { findExecutable, runCommand } from "./process.js";

export type ToolProbe = {
  name: string;
  available: boolean;
  path: string | null;
  version: string | null;
};

export type EnvNote = {
  severity: "error" | "warning" | "information";
  code: string;
  message: string;
  action: string;
};

export type LakeInfo = {
  lakeProject: boolean;
  lakefile: string | null;
  manifest: boolean;
};

export function parseToolVersion(text: string): string | null {
  const labeled = /version\s+v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/i.exec(text);
  if (labeled?.[1]) {
    return labeled[1];
  }
  const bare = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(text);
  return bare?.[1] ?? null;
}

export function toolchainPin(spec: string): string | null {
  const first = spec.trim().split(/\s+/)[0] ?? "";
  const match = /:v?(\d+\.\d+\.\d+)/.exec(first);
  return match?.[1] ?? null;
}

export function detectLake(workspace: string): LakeInfo {
  for (const name of ["lakefile.toml", "lakefile.lean"]) {
    const file = path.join(workspace, name);
    if (existsSync(file)) {
      return {
        lakeProject: true,
        lakefile: file,
        manifest: existsSync(path.join(workspace, "lake-manifest.json")),
      };
    }
  }
  return { lakeProject: false, lakefile: null, manifest: false };
}

export function readToolchainFile(workspace: string): { present: boolean; path: string; value: string | null } {
  const file = path.join(workspace, "lean-toolchain");
  if (!existsSync(file)) {
    return { present: false, path: file, value: null };
  }
  const value = readFileSync(file, "utf8").split(/\r?\n/)[0]?.trim() ?? "";
  return { present: true, path: file, value };
}

async function probe(name: string, executable: string | null, cwd: string, timeoutMs: number): Promise<ToolProbe> {
  if (!executable) {
    return { name, available: false, path: null, version: null };
  }
  const result = await runCommand({
    command: executable,
    args: ["--version"],
    cwd,
    timeoutMs,
    maxOutputBytes: 16_384,
  });
  const version = parseToolVersion(`${result.stdout}\n${result.stderr}`);
  return {
    name,
    available: result.spawnCode !== "ENOENT" && result.exitCode === 0,
    path: executable,
    version,
  };
}

export async function inspectToolchain(workspace: string, config: ResolvedConfig): Promise<{
  lake: LakeInfo;
  toolchain: { present: boolean; path: string; value: string | null; version: string | null };
  tools: { elan: ToolProbe; lean: ToolProbe; lake: ToolProbe };
  notes: EnvNote[];
  ok: boolean;
}> {
  const lake = detectLake(workspace);
  const toolchainFile = readToolchainFile(workspace);
  const timeoutMs = Math.min(15_000, config.commandTimeoutMs);
  const [elan, lean, lakeTool] = await Promise.all([
    probe("elan", findExecutable("elan", config.elanBin), workspace, timeoutMs),
    probe("lean", findExecutable("lean", config.leanBin), workspace, timeoutMs),
    probe("lake", findExecutable("lake", config.lakeBin), workspace, timeoutMs),
  ]);
  const pin = toolchainFile.value ? toolchainPin(toolchainFile.value) : null;
  const notes: EnvNote[] = [];

  if (!lean.available) {
    notes.push({
      severity: "error",
      code: "lean_missing",
      message: "The lean executable is not available on PATH or in ~/.elan/bin.",
      action:
        "Install elan from https://elan.lean-lang.org/ , then run `elan toolchain install stable` and open a new shell so `lean` is on PATH.",
    });
  }
  if (!elan.available) {
    notes.push({
      severity: "warning",
      code: "elan_missing",
      message: "elan is not available, so toolchain switches in lean-toolchain may not be honored.",
      action: "Install elan from https://elan.lean-lang.org/ and ensure ~/.elan/bin is on PATH.",
    });
  }
  if (lake.lakeProject && !lakeTool.available) {
    notes.push({
      severity: "error",
      code: "lake_missing",
      message: "This directory is a Lake project, but lake is not available.",
      action: "Install the Lean toolchain with elan. lake is shipped with Lean 4.",
    });
  }
  if (!lake.lakeProject) {
    notes.push({
      severity: "information",
      code: "not_a_lake_project",
      message: "No lakefile.toml or lakefile.lean was found in the workspace root.",
      action:
        "lean_check will call lean directly. Run `lake init <name>` in this directory if the file needs package dependencies.",
    });
  } else if (!lake.manifest) {
    notes.push({
      severity: "warning",
      code: "lake_manifest_missing",
      message: "The Lake project has no lake-manifest.json yet.",
      action: "Run `lake update` in this workspace before importing third-party libraries.",
    });
  }
  if (!toolchainFile.present) {
    notes.push({
      severity: "information",
      code: "toolchain_file_missing",
      message: "This workspace has no lean-toolchain file.",
      action:
        "Add a lean-toolchain file (for example `leanprover/lean4:stable`) so elan selects a known compiler. Parent directories are not read.",
    });
  } else if (pin && lean.version && pin !== lean.version) {
    notes.push({
      severity: "warning",
      code: "toolchain_mismatch",
      message: `lean-toolchain asks for ${pin}, but \`lean --version\` reported ${lean.version}.`,
      action: `From this directory run \`elan toolchain install ${toolchainFile.value}\` and retry so the elan shim selects that compiler.`,
    });
  }

  const blocking = notes.some((note) => note.severity === "error");
  return {
    lake,
    toolchain: { ...toolchainFile, version: pin },
    tools: { elan, lean, lake: lakeTool },
    notes,
    ok: lean.available && !blocking,
  };
}

export function leanRunner(
  workspace: string,
  file: string,
  config: ResolvedConfig,
): { command: string; args: string[]; mode: "lake" | "lean" } | null {
  if (detectLake(workspace).lakeProject) {
    const lakeBin = findExecutable("lake", config.lakeBin);
    if (lakeBin) {
      return { command: lakeBin, args: ["env", "lean", file], mode: "lake" };
    }
  }
  const leanBin = findExecutable("lean", config.leanBin);
  if (!leanBin) {
    return null;
  }
  return { command: leanBin, args: [file], mode: "lean" };
}

export function leanServer(
  workspace: string,
  config: ResolvedConfig,
): { command: string; args: string[] } | null {
  if (detectLake(workspace).lakeProject) {
    const lakeBin = findExecutable("lake", config.lakeBin);
    if (lakeBin) {
      return { command: lakeBin, args: ["serve"] };
    }
  }
  const leanBin = findExecutable("lean", config.leanBin);
  if (!leanBin) {
    return null;
  }
  return { command: leanBin, args: ["--server"] };
}
