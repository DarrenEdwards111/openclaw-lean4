import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getToolPluginMetadata } from "openclaw/plugin-sdk/tool-plugin";
import plugin from "../src/index.js";

type RegisteredTool = {
  name: string;
  execute: (id: string, params: unknown, signal?: AbortSignal) => Promise<{ details?: unknown }>;
};

describe("OpenClaw plugin registration", () => {
  it("registers the four Lean tools through defineToolPlugin", () => {
    const metadata = getToolPluginMetadata(plugin);
    expect(metadata?.id).toBe("openclaw-lean4");
    expect(metadata?.activation).toEqual({ onStartup: true });
    expect(metadata?.tools.map((tool) => tool.name)).toEqual([
      "lean_env_status",
      "lean_check",
      "lean_goals",
      "lean_audit",
    ]);
    expect(metadata?.tools.every((tool) => tool.workspaceAccess === "execute")).toBe(true);

    const manifest = JSON.parse(readFileSync(new URL("../openclaw.plugin.json", import.meta.url), "utf8")) as {
      id: string;
      contracts: { tools: string[] };
      skills: string[];
      categories: string[];
      configSchema: unknown;
      recommendedPrompts?: string[];
    };
    expect(manifest.id).toBe("openclaw-lean4");
    expect(manifest.contracts.tools).toEqual(metadata?.tools.map((tool) => tool.name));
    expect(manifest.configSchema).toEqual(metadata?.configSchema);
    expect(manifest.skills).toEqual(["skills/lean4"]);
    expect(manifest.categories).toEqual(["developer-tools"]);
    for (const prompt of manifest.recommendedPrompts ?? []) {
      expect(prompt.length).toBeLessThanOrEqual(128);
    }

    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      author: string;
      homepage: string;
      repository: { url: string };
      bugs: { url: string };
      version: string;
      openclaw: {
        extensions: string[];
        compat: { pluginApi: string };
        build: { openclawVersion: string };
      };
    };
    const repo = "https://github.com/DarrenEdwards111/openclaw-lean4";
    expect(pkg.author).toBe("Darren Edwards");
    expect(pkg.repository.url).toBe(repo);
    expect(pkg.homepage).toBe(repo);
    expect(pkg.bugs.url).toBe(`${repo}/issues`);
    expect(pkg.openclaw.compat.pluginApi).not.toBe(pkg.version);
    expect(pkg.openclaw.build.openclawVersion).not.toBe(pkg.version);
    expect(pkg.openclaw.extensions).toEqual(["./dist/index.js"]);
    expect(pkg.openclaw.compat.pluginApi).toBe(">=2026.5.17");
    expect(pkg.openclaw.build.openclawVersion).toBe("2026.12.6");

    const skill = readFileSync(new URL("../skills/lean4/SKILL.md", import.meta.url), "utf8");
    expect(skill.startsWith("---\n")).toBe(true);
    expect(skill).toContain("name: lean4");
  });

  it("returns a structured path-escape result from the registered tool", async () => {
    const tools = new Map<string, RegisteredTool>();
    const entry = plugin as unknown as {
      register: (api: {
        pluginConfig: Record<string, never>;
        registerTool: (tool: RegisteredTool, opts?: { workspaceAccess?: string }) => void;
      }) => void;
    };
    entry.register({
      pluginConfig: {},
      registerTool(tool) {
        tools.set(tool.name, tool);
      },
    });
    const check = tools.get("lean_check");
    expect(check).toBeDefined();
    const result = await check?.execute("call-1", { workspace: "/tmp", file: "/etc/passwd" });
    expect(result?.details).toMatchObject({
      ok: false,
      code: "path_escape",
      mode: "none",
      process: null,
    });
  });
});
