/**
 * Strict environment allowlist for every Lean, Lake, elan, and language-server child.
 *
 * The Gateway process usually holds provider API keys, channel tokens, and its own auth
 * secrets in its environment. Lean and Lake run user and model supplied metaprograms, so
 * children never inherit `process.env`. Only the toolchain and runtime variables below are
 * copied; everything else is dropped.
 */
export const CHILD_ENV_ALLOWLIST: readonly string[] = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TMPDIR",
  "TEMP",
  "TMP",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "ELAN_HOME",
  "LEAN_PATH",
  "LEAN_SYSROOT",
  "LAKE_HOME",
  "LAKE_NO_CLOUD_RELEASE",
  "SYSTEMROOT",
  "COMSPEC",
  "PATHEXT",
  "WINDIR",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
] as const;

/**
 * Build the environment for a child process from `source`. Names are matched exactly on
 * POSIX and case-insensitively on Windows, where `Path` and `PATH` are the same variable.
 * The result is a fresh object that never aliases `source`.
 */
export function buildChildEnv(
  source: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const insensitive = platform === "win32";
  const allowed = new Set(CHILD_ENV_ALLOWLIST);
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) {
      continue;
    }
    const probe = insensitive ? key.toUpperCase() : key;
    if (allowed.has(probe)) {
      result[key] = value;
    }
  }
  return result;
}
