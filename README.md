# openclaw-lean4

Native OpenClaw plugin that gives any model local Lean 4 tools: toolchain status, typechecking, language-server proof goals, and a strict `sorry` / axiom audit. No model provider and no API key are required. The compiler on the machine does the work.

The plugin is built against the OpenClaw tool-plugin contract as of **OpenClaw 2026.12.6** (npm `openclaw@2026.12.6`, `openclaw/plugin-sdk/tool-plugin`, which has been exported since `2026.5.17`). Plugin APIs are experimental. Re-run `openclaw plugins validate` when you move to a newer host.

## Tools

| Tool | What the model gets |
| --- | --- |
| `lean_env_status` | `elan`, `lean`, and `lake` versions, the workspace `lean-toolchain` file, whether the directory is a Lake project, and notes that say what to install or run. |
| `lean_check` | Diagnostics for one `.lean` file or a standalone snippet, the nested process exit code, and elapsed time. Uses `lake env lean` in a Lake project and `lean` otherwise. |
| `lean_goals` | Tactic goals (`$/lean/plainGoal`), expected type (`$/lean/plainTermGoal`), or hover type (`textDocument/hover`) at a 1-based line and column. |
| `lean_audit` | `sorry` / `admit` locations outside comments and strings, `#print axioms` for every theorem and lemma (or a named subset), and a boolean `verified`. |

`ok: true` means the tool observed Lean. It does not mean the proof is finished.

- `lean_check.succeeded` means the compiler exited 0 and reported no errors. `sorry` is often only a warning, so a successful check can still contain a hole.
- `lean_audit.verified` is the strict result. It is true only when the file typechecks, every audited declaration is found, none of them contains `sorry` or `admit`, and every axiom is in `{propext, Classical.choice, Quot.sound}` plus `extraStandardAxioms`. `sorryAx` always fails, even if someone lists it as an extra axiom.

The Lean exit code is `process.exitCode`. It is nested because OpenClaw treats a top-level `exitCode` as a host tool outcome. A compiler error stays an observation (`ok: true`, `succeeded: false`) so the model still receives the diagnostics. `timedOut: true` means this plugin killed the child after `timeoutMs`.

Positions are 1-based. Columns are UTF-16 code units, the same units the Lean language server uses. For `mode: "goal"` and `mode: "term"`, an omitted column means the end of the line. `mode: "hover"` requires a column on the identifier.

## Architecture

```
openclaw.plugin.json          discovery manifest (no code execution)
src/index.ts                  defineToolPlugin entry
src/tools.ts                  tool handlers
src/toolchain.ts              elan / lean / lake probes and command selection
src/lsp/                     JSON-RPC stdio client, framing, and session reuse
src/scan.ts + src/axioms.ts   sorry/admit lexer and #print axioms verdict
skills/lean4/SKILL.md         draft → goals → check → audit loop
```

`defineToolPlugin` from `openclaw/plugin-sdk/tool-plugin` registers the tools at startup and exposes static metadata. `openclaw.plugin.json` repeats `contracts.tools` and the config JSON Schema so the Gateway can validate configuration and route tools without loading this package. The bundled skill directory is `skills/lean4`, declared in the manifest `skills` array.

`lean_goals` starts `lake serve` in a Lake project and `lean --server` otherwise. One server is reused per workspace. It is closed after `lspIdleShutdownMs` of idle time, at `lspMaxLifetimeMs`, when the tool call is aborted, or when the process exits. Child processes are started in their own process group and killed with `SIGKILL` on timeout, output overflow, or shutdown, so a stuck `lake` grandchild does not keep the Gateway alive.

Lean elaborates the file it is given. Metaprograms and `#eval` in that file run with the privileges of the Gateway user. Point the tools at a project you trust. Set `workspaceRoot` so a call cannot select a directory outside that root. File paths are resolved with `realpath` and rejected when they escape the workspace through `..` or a symlink. Snippet and audit scratch files live under `workspace/.openclaw-lean4/` and are removed when the call finishes.

## Install into OpenClaw

The Gateway needs Node `24.16+` on the 24 line, or Node `26.1+`. This package typechecks on Node 22+; the host that loads it is the OpenClaw process.

```bash
npm install
npm run build
openclaw plugins install ./
openclaw plugins inspect openclaw-lean4 --runtime
```

From a packed tarball:

```bash
npm pack
openclaw plugins install npm-pack:./openclaw-lean4-0.1.0.tgz
```

Enable the plugin and, for a locked-down deployment, set the workspace root:

```json5
{
  plugins: {
    entries: {
      "openclaw-lean4": {
        enabled: true,
        config: {
          workspaceRoot: "/path/to/lean-project",
          commandTimeoutMs: 120000,
          lspRequestTimeoutMs: 30000,
          lspIdleShutdownMs: 60000
        }
      }
    }
  }
}
```

Restart or reload plugins after a rebuild. The skill `lean4` loads with the plugin and tells the agent to draft, inspect goals, check, then audit.

Add this to the Lean project's `.gitignore`:

```gitignore
.openclaw-lean4/
```

## Configuration

Every key is optional. Values outside the schema bounds are clamped. Relative `workspaceRoot` is resolved from the Gateway's working directory.

| Key | Default | Meaning |
| --- | --- | --- |
| `commandTimeoutMs` | `120000` | Ceiling for `lean` / `lake` checks and audits. A per-call `timeoutMs` cannot exceed it. |
| `lspRequestTimeoutMs` | `30000` | Ceiling for one language-server request. |
| `lspIdleShutdownMs` | `60000` | Close an idle `lean --server` / `lake serve`. |
| `lspMaxLifetimeMs` | `600000` | Restart a server after this lifetime. |
| `maxOutputBytes` | `200000` | Combined stdout and stderr kept from a child. Overflow kills the process. |
| `maxDiagnostics` | `200` | Diagnostics returned per call. |
| `maxFileBytes` | `500000` | Largest source file or snippet accepted. |
| `workspaceRoot` | unset | When set, every `workspace` argument must stay inside this directory. |
| `extraStandardAxioms` | `[]` | Extra axiom names treated as acceptable. `sorryAx`, `sorry`, and `admit` are ignored. |
| `leanBin`, `lakeBin`, `elanBin` | unset | Absolute executable paths. Non-absolute values are ignored. |

`native_decide` may depend on `Lean.ofReduceBool` and `Lean.trustCompiler`. Those fail a strict audit unless you add them in `extraStandardAxioms` on purpose.

## Example results

Toolchain missing:

```json
{
  "ok": false,
  "code": "toolchain_missing",
  "message": "The lean executable is not available on PATH or in ~/.elan/bin.",
  "lakeProject": false,
  "tools": {
    "elan": { "name": "elan", "available": false, "path": null, "version": null },
    "lean": { "name": "lean", "available": false, "path": null, "version": null },
    "lake": { "name": "lake", "available": false, "path": null, "version": null }
  },
  "notes": [
    {
      "severity": "error",
      "code": "lean_missing",
      "message": "The lean executable is not available on PATH or in ~/.elan/bin.",
      "action": "Install elan from https://elan.lean-lang.org/ , then run `elan toolchain install stable` and open a new shell so `lean` is on PATH."
    }
  ]
}
```

A type error (`lean_check`). `ok` stays true because the compiler ran:

```json
{
  "ok": true,
  "code": "checked",
  "succeeded": false,
  "errorCount": 1,
  "warningCount": 0,
  "mode": "lean",
  "process": { "exitCode": 1, "signal": null, "truncated": false },
  "diagnostics": [
    {
      "severity": "error",
      "line": 1,
      "column": 15,
      "file": "/work/Demo.lean",
      "message": "Unknown identifier `nope`"
    }
  ]
}
```

A failed audit:

```json
{
  "ok": true,
  "code": "audited",
  "verified": false,
  "message": "Audit failed: sorry/admit at 2:3; non-standard axioms hole: sorryAx.",
  "holesInScope": [{ "kind": "sorry", "line": 2, "column": 3 }],
  "theorems": [
    {
      "name": "hole",
      "found": true,
      "axioms": ["sorryAx"],
      "nonstandardAxioms": ["sorryAx"],
      "standard": false
    }
  ],
  "standardAxioms": ["propext", "Classical.choice", "Quot.sound"]
}
```

A goal query:

```json
{
  "ok": true,
  "code": "goals",
  "mode": "goal",
  "position": { "line": 2, "column": 8 },
  "goals": ["⊢ True"],
  "rendered": "⊢ True",
  "fileProcessing": false,
  "sessionReused": true
}
```

A path that leaves the workspace:

```json
{
  "ok": false,
  "code": "path_escape",
  "message": "Path escapes the workspace: /etc/passwd",
  "process": null
}
```

## Development

```bash
npm install
npm test
npm run typecheck
npm run lint
npm run build
```

`npm test` covers LSP framing, goal-payload parsing, the `sorry` / axiom verdict, path containment, process-group timeouts, output bounds, and plugin registration against the installed `openclaw` package. Registration calls `defineToolPlugin`'s `register` and checks `getToolPluginMetadata` against `openclaw.plugin.json`.

### Real Lean

The end-to-end test in `test/e2e-lean.test.ts` runs when `lean` is on `PATH` (including `~/.elan/bin`). It is skipped when `lean` is absent. `LEAN_E2E=0` skips it even if `lean` exists. `LEAN_E2E=1` fails the test instead of skipping when `lean` is absent.

```bash
curl -sSf https://elan.lean-lang.org/elan-init.sh | sh -s -- -y --default-toolchain leanprover/lean4:stable
export PATH="$HOME/.elan/bin:$PATH"
npm test
```

The e2e test typechecks a good file and an unknown identifier, audits `Classical.em` (expects `Classical.choice`) and a `sorry` proof (expects `sorryAx`), and asks the language server for the goal on the `by` line. It was run against Lean 4.36.0, Lake 5.0.0, and elan 4.5.0.

## Publish to ClawHub

Do not publish until you intend to. This repository does not publish itself.

The package name is unscoped `openclaw-lean4`. Source, issues, and the homepage are `https://github.com/DarrenEdwards111/openclaw-lean4`. A scoped name such as `@your-org/openclaw-lean4` can only be published by that owner. The manifest id `openclaw-lean4` must be unique among that owner's packages.

ClawHub requires `openclaw.plugin.json`, `openclaw.compat.pluginApi`, and `openclaw.build.openclawVersion`. Those fields are set explicitly in `package.json` and are not inferred from the package version. The runtime entry is `./dist/index.js`, so build before packing. This plugin was validated against host `2026.12.6`; `pluginApi` is `>=2026.5.17` because that is the first release that exports `openclaw/plugin-sdk/tool-plugin`. The manifest category is `developer-tools`.

```bash
npm run build
npm test
clawhub package validate .
clawhub package publish . --dry-run
# clawhub package publish .
```

Install from ClawHub later with:

```bash
openclaw plugins install openclaw-lean4
```

New releases stay out of public install surfaces until ClawHub's security checks finish. `clawhub skill publish` is a different command; the skill here ships inside the plugin package via `openclaw.plugin.json` `skills`, not as a separate skill publish.

## License

MIT
