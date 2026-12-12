import { defineToolPlugin } from "openclaw/plugin-sdk/tool-plugin";
import { Type } from "typebox";
import { configSchema, resolveConfig } from "./config.js";
import {
  auditSchema,
  checkSchema,
  envStatusSchema,
  goalsSchema,
  timeoutParam,
  workspaceParam,
} from "./schemas.js";
import { leanAudit, leanCheck, leanEnvStatus, leanGoals } from "./tools.js";

/** Appended to every tool that runs Lean or Lake so the execution surface is explicit to the model and the operator. */
const EXECUTION_NOTICE =
  "SECURITY: this tool executes Lean and Lake code locally. Typechecking elaborates the source, which runs Lean metaprograms, `#eval`, macros, and Lake build scripts with the operating-system privileges of the Gateway user, inside the configured project root. The child process gets only an allowlisted toolchain environment (no API keys or Gateway secrets), but this is not a sandbox. Use trusted projects, or run the Gateway inside an OS sandbox or container, and require host approval for untrusted code.";

const plugin = defineToolPlugin({
  id: "openclaw-lean4",
  name: "OpenClaw Lean 4",
  description:
    "Typecheck Lean 4 files, inspect tactic goals through the Lean language server, and audit sorry, admit, and non-standard axioms. Model-agnostic and local; no API keys. Runs Lean and Lake on the configured project root with the Gateway user's privileges: use trusted projects or an OS sandbox.",
  activation: { onStartup: true },
  configSchema,
  tools: (tool) => [
    tool({
      name: "lean_env_status",
      label: "Lean environment status",
      description:
        "Check elan, lean, lake, the workspace lean-toolchain file, and whether the directory is a Lake project. Returns versions plus actionable notes when a compiler or project file is missing or mismatched. Call this before the other Lean tools when the toolchain is unknown. No network and no API keys. It only runs `--version` probes; it does not elaborate Lean source or run project code.",
      parameters: Type.Object({ workspace: workspaceParam }, { additionalProperties: false }),
      outputSchema: envStatusSchema,
      workspaceAccess: "execute",
      execute: (params, config) => leanEnvStatus(params, resolveConfig(config)),
    }),
    tool({
      name: "lean_check",
      label: "Lean check",
      description:
        "Typecheck one Lean 4 file or a standalone snippet. Uses `lake env lean` inside a Lake project and `lean` otherwise. Returns diagnostics with severity, 1-based line, and 1-based column, plus the nested process exit code and elapsed time. sorry is often only a warning and can exit 0; call lean_audit before treating a proof as complete. " + EXECUTION_NOTICE,
      parameters: Type.Object(
        {
          workspace: workspaceParam,
          file: Type.Optional(
            Type.String({
              minLength: 1,
              maxLength: 4_096,
              description: "Lean file inside the workspace. Mutually exclusive with snippet.",
            }),
          ),
          snippet: Type.Optional(
            Type.String({
              maxLength: 500_000,
              description: "Full Lean source to typecheck as a temporary file inside the workspace.",
            }),
          ),
          timeoutMs: timeoutParam,
        },
        { additionalProperties: false },
      ),
      outputSchema: checkSchema,
      workspaceAccess: "execute",
      execute: (params, config, context) => leanCheck(params, resolveConfig(config), context.signal),
    }),
    tool({
      name: "lean_goals",
      label: "Lean goals",
      description:
        "Query the Lean 4 language server at a 1-based line and column. mode=goal returns tactic goals ($/lean/plainGoal). mode=term returns the expected type ($/lean/plainTermGoal). mode=hover returns textDocument/hover type information; hover requires column. When column is omitted for goal or term, the position is the end of the line. Reuses one server per workspace and shuts it down after the idle timeout. Use this to iterate a proof tactic by tactic. If fileProcessing is true, query the same position again. " + EXECUTION_NOTICE,
      parameters: Type.Object(
        {
          workspace: workspaceParam,
          file: Type.String({
            minLength: 1,
            maxLength: 4_096,
            description: "Lean file inside the workspace.",
          }),
          line: Type.Integer({ minimum: 1, description: "1-based line." }),
          column: Type.Optional(
            Type.Integer({
              minimum: 1,
              description: "1-based UTF-16 column. Required for mode=hover. Defaults to the end of the line for goal and term.",
            }),
          ),
          mode: Type.Optional(
            Type.Union([Type.Literal("goal"), Type.Literal("term"), Type.Literal("hover")], {
              description: "Which language-server query to run. Defaults to goal.",
            }),
          ),
          content: Type.Optional(
            Type.String({
              maxLength: 500_000,
              description: "Unsaved buffer contents. When omitted, the file is read from disk.",
            }),
          ),
          timeoutMs: timeoutParam,
        },
        { additionalProperties: false },
      ),
      outputSchema: goalsSchema,
      workspaceAccess: "execute",
      execute: (params, config, context) => leanGoals(params, resolveConfig(config), context.signal),
    }),
    tool({
      name: "lean_audit",
      label: "Lean audit",
      description:
        "Formally audit a Lean 4 file or named theorems. Finds sorry and admit outside comments and strings, runs #print axioms, and sets verified true only when every audited declaration typechecks, has no in-scope sorry or admit, and uses only propext, Classical.choice, and Quot.sound, plus configured extraStandardAxioms. sorryAx always fails the audit. Pass theorems to limit the axiom check to those names; otherwise every theorem and lemma in the file is audited. Declarations whose names cannot be queried, or that get no axiom report, make verified false and are listed in coverage. " + EXECUTION_NOTICE,
      parameters: Type.Object(
        {
          workspace: workspaceParam,
          file: Type.String({
            minLength: 1,
            maxLength: 4_096,
            description: "Lean file inside the workspace.",
          }),
          theorems: Type.Optional(
            Type.Array(Type.String({ minLength: 1, maxLength: 256 }), {
              maxItems: 50,
              description: "Optional dotted Lean names. When omitted, every theorem and lemma in the file is audited.",
            }),
          ),
          timeoutMs: timeoutParam,
        },
        { additionalProperties: false },
      ),
      outputSchema: auditSchema,
      workspaceAccess: "execute",
      execute: (params, config, context) => leanAudit(params, resolveConfig(config), context.signal),
    }),
  ],
});

export default plugin;
