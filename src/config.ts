import { Type, type Static } from "typebox";

/** Axioms accepted by a strict Lean 4 kernel audit. `sorryAx` is never added. */
export const BUILTIN_STANDARD_AXIOMS = ["propext", "Classical.choice", "Quot.sound"] as const;

const FORBIDDEN_EXTRA_AXIOMS = new Set(["sorryAx", "sorry", "admit"]);

// Lean identifiers: Unicode letters (except the reserved λ, Π, Σ), digits, `_`, `'`, `!`, `?`,
// and «quoted» components. Quoted components cannot contain guillemets or newlines, and no
// component can contain whitespace or command separators, so a matching name cannot inject Lean.
const NAME_COMPONENT =
  "(?:«[^«»\\r\\n]+»|[[\\p{L}_]--[λΠΣ]][[\\p{L}\\p{N}_'!?]--[λΠΣ]]*)";
export const LEAN_NAME = new RegExp(`^${NAME_COMPONENT}(?:\\.${NAME_COMPONENT})*$`, "v");

export const configSchema = Type.Object(
  {
    commandTimeoutMs: Type.Optional(
      Type.Integer({
        minimum: 1_000,
        maximum: 600_000,
        description: "Maximum milliseconds for a lean or lake process.",
      }),
    ),
    lspRequestTimeoutMs: Type.Optional(
      Type.Integer({
        minimum: 1_000,
        maximum: 180_000,
        description: "Maximum milliseconds for one Lean language-server request.",
      }),
    ),
    lspIdleShutdownMs: Type.Optional(
      Type.Integer({
        minimum: 1_000,
        maximum: 600_000,
        description: "Close an idle Lean language server after this many milliseconds.",
      }),
    ),
    lspMaxLifetimeMs: Type.Optional(
      Type.Integer({
        minimum: 5_000,
        maximum: 3_600_000,
        description: "Restart a Lean language server after this lifetime, even if it is busy.",
      }),
    ),
    maxOutputBytes: Type.Optional(
      Type.Integer({
        minimum: 4_096,
        maximum: 2_000_000,
        description: "Maximum combined stdout and stderr bytes kept from a child process.",
      }),
    ),
    maxDiagnostics: Type.Optional(
      Type.Integer({
        minimum: 1,
        maximum: 1_000,
        description: "Maximum diagnostics returned by one tool call.",
      }),
    ),
    maxFileBytes: Type.Optional(
      Type.Integer({
        minimum: 1_024,
        maximum: 2_000_000,
        description: "Maximum Lean source bytes read or accepted as a snippet.",
      }),
    ),
    workspaceRoot: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 4_096,
        description:
          "Absolute or process-relative directory. Every tool path must stay inside this directory.",
      }),
    ),
    extraStandardAxioms: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
        maxItems: 32,
        description:
          "Additional axiom names treated as acceptable. sorryAx, sorry, and admit are ignored.",
      }),
    ),
    leanBin: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 4_096,
        description: "Absolute path to the lean executable. Overrides PATH and ~/.elan/bin.",
      }),
    ),
    lakeBin: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 4_096,
        description: "Absolute path to the lake executable.",
      }),
    ),
    elanBin: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 4_096,
        description: "Absolute path to the elan executable.",
      }),
    ),
  },
  { additionalProperties: false },
);

export type LeanPluginConfig = Static<typeof configSchema>;

export type ResolvedConfig = {
  commandTimeoutMs: number;
  lspRequestTimeoutMs: number;
  lspIdleShutdownMs: number;
  lspMaxLifetimeMs: number;
  maxOutputBytes: number;
  maxDiagnostics: number;
  maxFileBytes: number;
  workspaceRoot: string | null;
  extraStandardAxioms: string[];
  leanBin: string | null;
  lakeBin: string | null;
  elanBin: string | null;
  standardAxioms: string[];
};

const DEFAULTS = {
  commandTimeoutMs: 120_000,
  lspRequestTimeoutMs: 30_000,
  lspIdleShutdownMs: 60_000,
  lspMaxLifetimeMs: 600_000,
  maxOutputBytes: 200_000,
  maxDiagnostics: 200,
  maxFileBytes: 500_000,
} as const;

function clamp(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.trunc(value);
  if (rounded < min) {
    return min;
  }
  if (rounded > max) {
    return max;
  }
  return rounded;
}

function absoluteBin(value: string | undefined): string | null {
  if (!value) {
    return null;
  }
  if (!value.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(value)) {
    return null;
  }
  return value;
}

export function standardAxiomSet(extra: readonly string[] | undefined): string[] {
  const names = new Set<string>(BUILTIN_STANDARD_AXIOMS);
  for (const name of extra ?? []) {
    if (!LEAN_NAME.test(name) || FORBIDDEN_EXTRA_AXIOMS.has(name)) {
      continue;
    }
    names.add(name);
  }
  return [...names];
}

export function resolveConfig(input: LeanPluginConfig | undefined): ResolvedConfig {
  const config = input ?? {};
  const extra = (config.extraStandardAxioms ?? []).filter(
    (name): name is string => typeof name === "string",
  );
  return {
    commandTimeoutMs: clamp(config.commandTimeoutMs, DEFAULTS.commandTimeoutMs, 1_000, 600_000),
    lspRequestTimeoutMs: clamp(config.lspRequestTimeoutMs, DEFAULTS.lspRequestTimeoutMs, 1_000, 180_000),
    lspIdleShutdownMs: clamp(config.lspIdleShutdownMs, DEFAULTS.lspIdleShutdownMs, 1_000, 600_000),
    lspMaxLifetimeMs: clamp(config.lspMaxLifetimeMs, DEFAULTS.lspMaxLifetimeMs, 5_000, 3_600_000),
    maxOutputBytes: clamp(config.maxOutputBytes, DEFAULTS.maxOutputBytes, 4_096, 2_000_000),
    maxDiagnostics: clamp(config.maxDiagnostics, DEFAULTS.maxDiagnostics, 1, 1_000),
    maxFileBytes: clamp(config.maxFileBytes, DEFAULTS.maxFileBytes, 1_024, 2_000_000),
    workspaceRoot: config.workspaceRoot ?? null,
    extraStandardAxioms: extra,
    leanBin: absoluteBin(config.leanBin),
    lakeBin: absoluteBin(config.lakeBin),
    elanBin: absoluteBin(config.elanBin),
    standardAxioms: standardAxiomSet(extra),
  };
}

export function capTimeout(requested: number | undefined, ceiling: number): number {
  if (typeof requested !== "number" || !Number.isFinite(requested)) {
    return ceiling;
  }
  const rounded = Math.trunc(requested);
  if (rounded < 1) {
    return ceiling;
  }
  return Math.min(rounded, ceiling);
}
