import { describe, expect, it } from "vitest";
import { buildChildEnv, CHILD_ENV_ALLOWLIST } from "../src/env.js";
import { runCommand, spawnTracked } from "../src/process.js";

const SECRETS = {
  OPENAI_API_KEY: "sk-openai-secret",
  ANTHROPIC_API_KEY: "sk-ant-secret",
  OPENCLAW_GATEWAY_TOKEN: "gateway-secret",
  TELEGRAM_BOT_TOKEN: "123:telegram-secret",
  GITHUB_TOKEN: "ghp_secret",
  AWS_SECRET_ACCESS_KEY: "aws-secret",
  NODE_OPTIONS: "--require /tmp/evil.js",
  LD_PRELOAD: "/tmp/evil.so",
};

const PRINT_ENV = "process.stdout.write(JSON.stringify(process.env))";

function parseEnv(stdout: string): Record<string, string> {
  return JSON.parse(stdout) as Record<string, string>;
}

describe("child environment allowlist", () => {
  it("lists exactly the documented toolchain and runtime variables", () => {
    expect([...CHILD_ENV_ALLOWLIST].sort()).toEqual(
      [
        "PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TMPDIR", "TEMP", "TMP",
        "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "ELAN_HOME", "LEAN_PATH", "LEAN_SYSROOT",
        "LAKE_HOME", "LAKE_NO_CLOUD_RELEASE", "SYSTEMROOT", "COMSPEC", "PATHEXT", "WINDIR", "USERPROFILE",
        "LOCALAPPDATA", "APPDATA",
      ].sort(),
    );
  });

  it("keeps allowlisted variables and strips secrets and unrelated variables", () => {
    const env = buildChildEnv({ ...SECRETS, PATH: "/usr/bin", ELAN_HOME: "/home/u/.elan", HOME: "/home/u", RANDOM_VAR: "x" }, "linux");
    expect(env).toEqual({ PATH: "/usr/bin", ELAN_HOME: "/home/u/.elan", HOME: "/home/u" });
  });

  it("does not alias or mutate the source environment", () => {
    const source = { PATH: "/bin", OPENAI_API_KEY: "k" };
    const env = buildChildEnv(source, "linux");
    env.PATH = "/changed";
    expect(source).toEqual({ PATH: "/bin", OPENAI_API_KEY: "k" });
  });

  it("matches names case-insensitively on Windows only", () => {
    expect(buildChildEnv({ Path: "C:\\bin", SystemRoot: "C:\\Windows", openai_api_key: "k" }, "win32")).toEqual({
      Path: "C:\\bin",
      SystemRoot: "C:\\Windows",
    });
    expect(buildChildEnv({ Path: "/bin", PATH: "/usr/bin" }, "linux")).toEqual({ PATH: "/usr/bin" });
  });

  it("strips secrets from a real child started with runCommand and an explicit env", async () => {
    const result = await runCommand({
      command: process.execPath,
      args: ["-e", PRINT_ENV],
      cwd: process.cwd(),
      timeoutMs: 10_000,
      maxOutputBytes: 100_000,
      env: { ...SECRETS, PATH: "/custom/bin", ELAN_HOME: "/custom/elan" },
    });
    expect(result.exitCode).toBe(0);
    const seen = parseEnv(result.stdout);
    expect(seen.PATH).toBe("/custom/bin");
    expect(seen.ELAN_HOME).toBe("/custom/elan");
    for (const key of Object.keys(SECRETS)) {
      expect(seen[key], key).toBeUndefined();
    }
  });

  it("does not inherit the Gateway process.env when no env is given", async () => {
    const saved = { ...process.env };
    Object.assign(process.env, SECRETS, { ELAN_HOME: "/gateway/elan" });
    try {
      const result = await runCommand({
        command: process.execPath,
        args: ["-e", PRINT_ENV],
        cwd: process.cwd(),
        timeoutMs: 10_000,
        maxOutputBytes: 100_000,
      });
      const seen = parseEnv(result.stdout);
      expect(seen.ELAN_HOME).toBe("/gateway/elan");
      expect(seen.PATH).toBe(process.env.PATH);
      for (const key of Object.keys(SECRETS)) {
        expect(seen[key], key).toBeUndefined();
      }
    } finally {
      for (const key of Object.keys(SECRETS)) {
        delete process.env[key];
      }
      if (saved.ELAN_HOME === undefined) {
        delete process.env.ELAN_HOME;
      } else {
        process.env.ELAN_HOME = saved.ELAN_HOME;
      }
    }
  });

  it("strips secrets for long-lived stdio children such as the language server", async () => {
    Object.assign(process.env, SECRETS);
    try {
      const child = spawnTracked(process.execPath, ["-e", PRINT_ENV], {
        cwd: process.cwd(),
        stdio: ["pipe", "pipe", "pipe"],
      });
      const chunks: Buffer[] = [];
      child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
      await new Promise((resolve) => child.once("exit", resolve));
      const seen = parseEnv(Buffer.concat(chunks).toString("utf8"));
      for (const key of Object.keys(SECRETS)) {
        expect(seen[key], key).toBeUndefined();
      }
    } finally {
      for (const key of Object.keys(SECRETS)) {
        delete process.env[key];
      }
    }
  });
});
