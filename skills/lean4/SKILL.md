---
name: lean4
description: Draft a Lean 4 proof, inspect tactic goals, typecheck, and audit sorry plus axioms before calling it done.
version: 0.1.1
---

# Lean 4 proof loop

Use the `openclaw-lean4` tools. They are local and model-agnostic: any model can call them, and they do not need an API key. Do not claim a proof is verified until `lean_audit` returns `verified: true`.

## Loop

1. Call `lean_env_status` when the toolchain is unknown. If `ok` is false, follow the `notes[].action` text. Install elan from https://elan.lean-lang.org/ when `lean` is missing. Inside a Lake project, run `lake update` when the manifest note says so.
2. Draft or edit the `.lean` file in the workspace. Prefer a Lake project (`lakefile.toml` or `lakefile.lean` plus `lean-toolchain`) when the file imports other modules.
3. Put a single `sorry` at the current proof step. Call `lean_goals` with `mode: "goal"` on that line. Omit `column` to query the end of the line. Read `goals` and `rendered`.
4. Replace `sorry` with one tactic. Call `lean_goals` again at the new cursor position. Repeat. Use `mode: "term"` to see the expected type, and `mode: "hover"` with a column on an identifier for its type.
5. If `fileProcessing` is true and `goals` is empty, query the same position once more. The language server is still elaborating.
6. Call `lean_check` on the file. `succeeded: true` means the compiler exited 0 and reported no errors. Warnings still matter. `sorry` is often only a warning, so a clean exit code is not a finished proof.
7. Call `lean_audit` on the file, or pass `theorems` to limit the check to specific dotted names. Trust `verified`, not a summary you wrote yourself.

Stop when `lean_audit.verified` is true. Otherwise keep the loop going and quote the `holesInScope`, `theorems[].nonstandardAxioms`, and `diagnostics` in the next edit.

## Security: this executes code

Lean typechecking and every `lake` command run Lean and Lake metaprograms (`#eval`, macros, tactics, lakefile and build scripts) locally on the configured project root, with the operating-system privileges of the Gateway user. The plugin passes children only an allowlisted toolchain environment (no API keys or Gateway secrets), but it is not a sandbox.

- Only point the tools at projects you trust. Do not run `lean_check`, `lean_goals`, or `lean_audit` on source from an untrusted origin without the user's approval.
- For untrusted code, the operator should run the Gateway inside an OS sandbox or container with host approvals. Tell the user if you are asked to run code you cannot vouch for.
- Never put secrets or private data into snippets or files you check, and do not write `#eval` or `IO` code that reads the environment, files outside the project, or the network.

## How to read results

- Positions in tool arguments and diagnostics are 1-based. Language-server columns are UTF-16 code units, matching the Lean server.
- `ok: true` means the tool ran and observed Lean. It does not mean the proof is done. `lean_check.succeeded` means the file typechecked. `lean_audit.verified` is the strict pass.
- The Lean process exit code is `process.exitCode`. It is nested so a nonzero compiler status stays an observation instead of a host-level tool failure. `timedOut: true` means the plugin killed the child after `timeoutMs`.
- A file-wide audit covers every `theorem` and `lemma`. Pass `theorems` to audit named declarations only. Holes outside those declaration spans stay in `holes` and do not fail `verified` when every requested name was found and its own span and axioms are clean. If a requested name is not found in the file, any hole in the file fails that audit.
- `verified` is true only when the file typechecks, every audited declaration is found, none of them uses an in-scope `sorry` or `admit`, and every axiom is in `{propext, Classical.choice, Quot.sound}` plus the operator's `extraStandardAxioms`. `sorryAx` always fails.
- `coverage` lists `discovered`, `audited`, `unsupported`, and `missing` declarations. Unicode and «quoted» names are audited. Any `unsupported` or `missing` entry makes `verified` false: rename the declaration or pass it in `theorems`, and do not claim a result until both lists are empty.
- `native_decide` / `decide` can pull `Lean.ofReduceBool` and `Lean.trustCompiler`. Those fail a strict audit unless the operator adds them deliberately. Do not add `sorryAx`.

## Paths and timeouts

- Pass `workspace` as the project directory. Every `file` path must stay inside it. `..` and symlinks that leave the directory are rejected with `path_escape`.
- Set the plugin config `workspaceRoot` so a tool call cannot select a directory outside that root.
- Temporary snippet and audit files are created under `workspace/.openclaw-lean4/` and removed when the call finishes. Add that directory to the project's `.gitignore`.
- Raise `timeoutMs` on a call only up to the configured ceiling. A timeout stops the process group so `lake` grandchildren do not keep running.

## Server lifetime

`lean_goals` starts `lake serve` in a Lake project and `lean --server` otherwise. The same server is reused for that workspace, then shut down after `lspIdleShutdownMs` of idle time or at `lspMaxLifetimeMs`. Do not start your own `lean --server` alongside it.
