# openclaw-lean4

OpenClaw plugin that gives any model local Lean 4 tools: toolchain status, typechecking, language-server proof goals, and a strict `sorry` / axiom audit. No model provider and no API key are needed. The Lean compiler on your machine does the work.

> **Security: this plugin executes Lean and Lake code locally.** Read [Security and execution surface](#security-and-execution-surface) before pointing it at a project you did not write.

## Quick install

You need [elan](https://elan.lean-lang.org/) (so `lean` and `lake` are on `PATH` or in `~/.elan/bin`) and OpenClaw `2026.5.17` or newer.

```bash
openclaw plugins install clawhub:openclaw-lean4
openclaw plugins inspect openclaw-lean4 --runtime
```

Minimal configuration. Every key is optional, but `workspaceRoot` is strongly recommended:

```json5
{
  plugins: {
    entries: {
      "openclaw-lean4": {
        enabled: true,
        config: { workspaceRoot: "/path/to/lean-project" }
      }
    }
  }
}
```

Restart or reload plugins, then ask the agent to call `lean_env_status`. Add `.openclaw-lean4/` to the project's `.gitignore` (scratch files live there while a call runs).

## 5-minute example: inspect a goal, verify, audit

1. Create `Demo.lean` inside your `workspaceRoot`:

```lean
theorem and_swap (p q : Prop) (hp : p) (hq : q) : q ∧ p := by
  sorry
```

2. Paste this prompt to your agent:

   > Use the lean4 tools on `Demo.lean`. Show the proof goal at the `sorry` on line 2, replace `sorry` with a tactic that closes it, then run lean_check and lean_audit and tell me whether it is verified.

3. Under the hood the agent makes these calls (you can issue them yourself):

```json
{ "tool": "lean_goals", "params": { "file": "Demo.lean", "line": 2, "mode": "goal" } }
```

   Expected goal: `p q : Prop`, `hp : p`, `hq : q`, `⊢ q ∧ p`. The agent then edits the file to `exact ⟨hq, hp⟩` and runs:

```json
{ "tool": "lean_check", "params": { "file": "Demo.lean" } }
{ "tool": "lean_audit", "params": { "file": "Demo.lean" } }
```

   Expected: `lean_check.succeeded: true` and `lean_audit.verified: true` with `coverage: { discovered: 1, audited: 1, unsupported: [], missing: [] }`. With the `sorry` still in place, `lean_check` succeeds with a warning but `lean_audit` returns `verified: false` and reports the hole and `sorryAx`.

## Tools

| Tool | What the model gets |
| --- | --- |
| `lean_env_status` | `elan`, `lean`, `lake` versions, the `lean-toolchain` file, whether the directory is a Lake project, and notes on what to install. Only runs `--version` probes. |
| `lean_check` | Diagnostics for one `.lean` file or a snippet, the nested process exit code, and elapsed time. Uses `lake env lean` in a Lake project and `lean` otherwise. |
| `lean_goals` | Tactic goals, expected type, or hover type at a 1-based line and column from the Lean language server. |
| `lean_audit` | `sorry` / `admit` locations outside comments and strings, `#print axioms` for every theorem and lemma (or a named subset), a `coverage` report, and a boolean `verified`. |

`ok: true` means the tool observed Lean, not that the proof is finished.

- `lean_check.succeeded`: the compiler exited 0 with no errors. `sorry` is usually only a warning, so this can still contain a hole.
- `lean_audit.verified`: the strict result. True only when the file typechecks, every audited declaration is found and has an axiom report, none contains `sorry` / `admit`, and every axiom is in `{propext, Classical.choice, Quot.sound}` plus `extraStandardAxioms`. `sorryAx` always fails.
- `lean_audit.coverage` (new in 0.1.1): `discovered`, `audited`, `unsupported`, and `missing` declarations. File-wide audits support Unicode and «quoted» names (for example `theorem naïve`). A declaration whose name cannot be queried safely, or that gets no axiom report, makes `verified` false instead of being skipped.
- The Lean exit code is `process.exitCode`, nested so a compiler error stays an observation. `timedOut: true` means this plugin killed the child after `timeoutMs`.
- Positions are 1-based; columns are UTF-16 code units. An omitted column means end of line for `goal` and `term`; `hover` needs a column.

## Security and execution surface

Lean is a programming language. Elaborating a file runs its metaprograms, macros, `#eval`, and (in a Lake project) the lakefile and build scripts. `lean_check`, `lean_goals`, `lean_audit`, and any `lake` invocation therefore **execute code from the project and from model-supplied snippets, locally, on the configured project root, with the operating-system privileges of the Gateway user.** The plugin is not a sandbox.

What the plugin does:

- **Strict environment allowlist.** Every `lean` / `lake` / `elan` / language-server child gets only: `PATH`, `HOME`, `USER`, `LOGNAME`, `LANG`, `LC_ALL`, `LC_CTYPE`, `TERM`, `TMPDIR`, `TEMP`, `TMP`, `XDG_CACHE_HOME`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `ELAN_HOME`, `LEAN_PATH`, `LEAN_SYSROOT`, `LAKE_HOME`, `LAKE_NO_CLOUD_RELEASE`, and the Windows variables `SYSTEMROOT`, `COMSPEC`, `PATHEXT`, `WINDIR`, `USERPROFILE`, `LOCALAPPDATA`, `APPDATA`. Provider API keys, channel tokens, and Gateway secrets are not inherited.
- No shell: commands are spawned with an argument array (`shell: false`), and theorem names are validated against a Lean name grammar before they reach a `#print axioms` query.
- Paths are resolved with `realpath` and rejected if they leave the workspace (`..` or symlinks). Set `workspaceRoot` to pin the root.
- Timeouts and output limits (`commandTimeoutMs`, `maxOutputBytes`, `maxFileBytes`). Each child runs in its own process group that is killed on timeout, overflow, abort, or shutdown.

What it cannot do: block filesystem access outside the workspace, block network access, or cap CPU and memory. The allowlist does not hide files under `HOME` that Lean code can read. For anything beyond projects you trust:

- run the Gateway (or a dedicated Lean worker) as an unprivileged user inside an OS sandbox or container, with only the project mounted and outbound network denied by default;
- keep Gateway credentials and config out of that user's home;
- do dependency downloads (`lake update`) in a separate, approved step;
- require host approval for these tools when the project or snippet is untrusted.

## Install from source

```bash
npm install
npm run build
openclaw plugins install ./
```

From a packed tarball: `npm pack`, then `openclaw plugins install npm-pack:./openclaw-lean4-0.1.1.tgz`. The Gateway needs Node 24.16+ on the 24 line, or Node 26.1+; the package typechecks on Node 22+.

## Configuration

Every key is optional. Out-of-range values are clamped. A relative `workspaceRoot` resolves from the Gateway's working directory.

| Key | Default | Meaning |
| --- | --- | --- |
| `commandTimeoutMs` | `120000` | Ceiling for `lean` / `lake` checks and audits. A per-call `timeoutMs` cannot exceed it. |
| `lspRequestTimeoutMs` | `30000` | Ceiling for one language-server request. |
| `lspIdleShutdownMs` | `60000` | Close an idle language server. |
| `lspMaxLifetimeMs` | `600000` | Restart a server after this lifetime. |
| `maxOutputBytes` | `200000` | Combined stdout and stderr kept from a child. Overflow kills the process. |
| `maxDiagnostics` | `200` | Diagnostics returned per call. |
| `maxFileBytes` | `500000` | Largest source file or snippet accepted. |
| `workspaceRoot` | unset | When set, every `workspace` argument must stay inside it. |
| `extraStandardAxioms` | `[]` | Extra acceptable axiom names. `sorryAx`, `sorry`, `admit` are ignored. |
| `leanBin`, `lakeBin`, `elanBin` | unset | Absolute executable paths. Non-absolute values are ignored. |

`native_decide` can depend on `Lean.ofReduceBool` and `Lean.trustCompiler`, which fail a strict audit unless you add them to `extraStandardAxioms` on purpose.

## Architecture

```
openclaw.plugin.json          discovery manifest
src/index.ts                  defineToolPlugin entry
src/tools.ts                  tool handlers
src/toolchain.ts              elan / lean / lake probes and command selection
src/process.ts + src/env.ts   spawning, limits, and the environment allowlist
src/lsp/                      JSON-RPC stdio client, framing, session reuse
src/scan.ts + src/axioms.ts   sorry/admit lexer and #print axioms verdict
skills/lean4/SKILL.md         draft → goals → check → audit loop
```

`lean_goals` starts `lake serve` in a Lake project and `lean --server` otherwise, reuses one server per workspace, and closes it after the idle timeout, at max lifetime, on abort, or on exit.

## Development

```bash
npm install
npm test
npm run typecheck
npm run lint
npm run build
```

The real-Lean end-to-end suite runs when `lean` is on `PATH`. `LEAN_E2E=0` skips it; `LEAN_E2E=1` fails instead of skipping when `lean` is absent.

## Publish to ClawHub

```bash
npm run build
npm test
clawhub package validate .
clawhub package publish . --dry-run
```

New releases stay out of public install surfaces until ClawHub's security checks finish.

## License

MIT
