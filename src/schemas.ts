import { Type, type Static } from "typebox";

export const diagnosticSchema = Type.Object(
  {
    severity: Type.Union([
      Type.Literal("error"),
      Type.Literal("warning"),
      Type.Literal("information"),
      Type.Literal("hint"),
    ]),
    line: Type.Union([Type.Integer(), Type.Null()]),
    column: Type.Union([Type.Integer(), Type.Null()]),
    file: Type.Union([Type.String(), Type.Null()]),
    message: Type.String(),
  },
  { additionalProperties: false },
);

export const processSchema = Type.Object(
  {
    command: Type.Array(Type.String()),
    exitCode: Type.Union([Type.Integer(), Type.Null()]),
    signal: Type.Union([Type.String(), Type.Null()]),
    truncated: Type.Boolean(),
    stdoutPreview: Type.String(),
    stderrPreview: Type.String(),
  },
  { additionalProperties: false },
);

const toolProbeSchema = Type.Object(
  {
    name: Type.String(),
    available: Type.Boolean(),
    path: Type.Union([Type.String(), Type.Null()]),
    version: Type.Union([Type.String(), Type.Null()]),
  },
  { additionalProperties: false },
);

const noteSchema = Type.Object(
  {
    severity: Type.Union([Type.Literal("error"), Type.Literal("warning"), Type.Literal("information")]),
    code: Type.String(),
    message: Type.String(),
    action: Type.String(),
  },
  { additionalProperties: false },
);

export const envStatusSchema = Type.Object(
  {
    ok: Type.Boolean(),
    code: Type.String(),
    message: Type.String(),
    elapsedMs: Type.Integer(),
    timedOut: Type.Boolean(),
    timeoutMs: Type.Integer(),
    workspace: Type.String(),
    lakeProject: Type.Boolean(),
    lakefile: Type.Union([Type.String(), Type.Null()]),
    manifestPresent: Type.Boolean(),
    toolchain: Type.Object(
      {
        present: Type.Boolean(),
        path: Type.String(),
        value: Type.Union([Type.String(), Type.Null()]),
        version: Type.Union([Type.String(), Type.Null()]),
      },
      { additionalProperties: false },
    ),
    tools: Type.Object(
      {
        elan: toolProbeSchema,
        lean: toolProbeSchema,
        lake: toolProbeSchema,
      },
      { additionalProperties: false },
    ),
    notes: Type.Array(noteSchema),
  },
  { additionalProperties: false },
);

export const checkSchema = Type.Object(
  {
    ok: Type.Boolean(),
    code: Type.String(),
    message: Type.String(),
    elapsedMs: Type.Integer(),
    timedOut: Type.Boolean(),
    timeoutMs: Type.Integer(),
    succeeded: Type.Boolean(),
    errorCount: Type.Integer(),
    warningCount: Type.Integer(),
    diagnosticsTruncated: Type.Boolean(),
    workspace: Type.String(),
    file: Type.Union([Type.String(), Type.Null()]),
    mode: Type.Union([Type.Literal("lake"), Type.Literal("lean"), Type.Literal("none")]),
    process: Type.Union([processSchema, Type.Null()]),
    diagnostics: Type.Array(diagnosticSchema),
  },
  { additionalProperties: false },
);

export const goalsSchema = Type.Object(
  {
    ok: Type.Boolean(),
    code: Type.String(),
    message: Type.String(),
    elapsedMs: Type.Integer(),
    timedOut: Type.Boolean(),
    timeoutMs: Type.Integer(),
    workspace: Type.String(),
    file: Type.Union([Type.String(), Type.Null()]),
    mode: Type.Union([Type.Literal("goal"), Type.Literal("term"), Type.Literal("hover")]),
    position: Type.Object(
      {
        line: Type.Integer(),
        column: Type.Integer(),
      },
      { additionalProperties: false },
    ),
    goals: Type.Array(Type.String()),
    rendered: Type.String(),
    termGoal: Type.Union([Type.String(), Type.Null()]),
    hover: Type.Union([Type.String(), Type.Null()]),
    fileProcessing: Type.Boolean(),
    sessionReused: Type.Boolean(),
    diagnosticsTruncated: Type.Boolean(),
    diagnostics: Type.Array(diagnosticSchema),
  },
  { additionalProperties: false },
);

const holeSchema = Type.Object(
  {
    kind: Type.Union([Type.Literal("sorry"), Type.Literal("admit")]),
    line: Type.Integer(),
    column: Type.Integer(),
  },
  { additionalProperties: false },
);

const theoremSchema = Type.Object(
  {
    name: Type.String(),
    found: Type.Boolean(),
    axioms: Type.Array(Type.String()),
    nonstandardAxioms: Type.Array(Type.String()),
    standard: Type.Boolean(),
  },
  { additionalProperties: false },
);

const coverageSchema = Type.Object(
  {
    discovered: Type.Integer({ description: "Theorem and lemma declarations the scanner found (or names requested)." }),
    audited: Type.Integer({ description: "Names that received a successful #print axioms report." }),
    unsupported: Type.Array(Type.String(), {
      description: "Declarations whose name could not be safely queried. Any entry makes verified false.",
    }),
    missing: Type.Array(Type.String(), {
      description: "Queried names with no axiom report from Lean. Any entry makes verified false.",
    }),
  },
  { additionalProperties: false },
);

export const auditSchema = Type.Object(
  {
    ok: Type.Boolean(),
    code: Type.String(),
    message: Type.String(),
    elapsedMs: Type.Integer(),
    timedOut: Type.Boolean(),
    timeoutMs: Type.Integer(),
    verified: Type.Boolean(),
    succeeded: Type.Boolean(),
    scope: Type.Union([Type.Literal("file"), Type.Literal("theorems")]),
    workspace: Type.String(),
    file: Type.Union([Type.String(), Type.Null()]),
    standardAxioms: Type.Array(Type.String()),
    holes: Type.Array(holeSchema),
    holesInScope: Type.Array(holeSchema),
    theorems: Type.Array(theoremSchema),
    coverage: coverageSchema,
    errorCount: Type.Integer(),
    warningCount: Type.Integer(),
    diagnosticsTruncated: Type.Boolean(),
    process: Type.Union([processSchema, Type.Null()]),
    diagnostics: Type.Array(diagnosticSchema),
  },
  { additionalProperties: false },
);

export type EnvStatusResult = Static<typeof envStatusSchema>;
export type CheckResult = Static<typeof checkSchema>;
export type GoalsResult = Static<typeof goalsSchema>;
export type AuditResult = Static<typeof auditSchema>;

export const workspaceParam = Type.Optional(
  Type.String({
    minLength: 1,
    maxLength: 4_096,
    description:
      "Workspace directory. Relative paths resolve from the process working directory. Every file path must stay inside this directory.",
  }),
);

export const timeoutParam = Type.Optional(
  Type.Integer({
    minimum: 1,
    maximum: 600_000,
    description: "Per-call timeout in milliseconds. Cannot exceed the configured command or LSP timeout.",
  }),
);
