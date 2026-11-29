import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { getPackageVersion } from "../utils/version.js";

interface ConfigTarget {
  name: string;
  configPath: string;
  type: "claude_desktop" | "cursor" | "windsurf" | "antigravity" | "claude_code";
}

// Pin @latest so npx refreshes past stale entries in ~/.npm/_npx
const FFMPEG_PACKAGE_SPEC = "@ash_j1997/ffmpeg-mcp-server@latest";

function buildServerEntry() {
  return {
    command: "npx",
    args: ["-y", FFMPEG_PACKAGE_SPEC],
  };
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function runSetupCli(options?: {
  homeDir?: string;
  platform?: NodeJS.Platform;
}): Promise<void> {
  const version = getPackageVersion();
  console.log(`
╔═══════════════════════════════════════════════════════════════╗
║   🎬 FFmpeg MCP Server - Automatic Client Setup Wizard        ║
║   v${version} • https://github.com/Ashutos1997/ffmpeg-mcp-server   ║
╚═══════════════════════════════════════════════════════════════╝
`);

  const home = options?.homeDir ?? os.homedir();
  const platform = options?.platform ?? os.platform();

  const targets: ConfigTarget[] = [];

  // 1. Claude Desktop
  if (platform === "darwin") {
    targets.push({
      name: "Claude Desktop (macOS)",
      configPath: path.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json"),
      type: "claude_desktop",
    });
  } else if (platform === "win32") {
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    targets.push({
      name: "Claude Desktop (Windows)",
      configPath: path.join(appData, "Claude", "claude_desktop_config.json"),
      type: "claude_desktop",
    });
  } else {
    targets.push({
      name: "Claude Desktop (Linux)",
      configPath: path.join(home, ".config", "Claude", "claude_desktop_config.json"),
      type: "claude_desktop",
    });
  }

  // 2. Cursor
  targets.push({
    name: "Cursor (Global)",
    configPath: path.join(home, ".cursor", "mcp.json"),
    type: "cursor",
  });

  // 3. Windsurf
  targets.push({
    name: "Windsurf (Global)",
    configPath: path.join(home, ".codeium", "windsurf", "mcp_config.json"),
    type: "windsurf",
  });

  // 4. Antigravity
  targets.push({
    name: "Antigravity (Global)",
    configPath: path.join(home, ".gemini", "config", "mcp_config.json"),
    type: "antigravity",
  });

  // 5. Claude Code
  targets.push({
    name: "Claude Code",
    configPath: path.join(home, ".claude", "mcp.json"),
    type: "claude_code",
  });

  let configuredCount = 0;

  for (const target of targets) {
    const parentDir = path.dirname(target.configPath);
    const parentExists = fs.existsSync(parentDir);
    const fileExists = fs.existsSync(target.configPath);

    if (parentExists || fileExists) {
      try {
        let config: Record<string, any> = {};
        if (fileExists) {
          const raw = fs.readFileSync(target.configPath, "utf8");
          if (raw.trim().length > 0) {
            let parsed: unknown;
            try {
              parsed = JSON.parse(raw);
            } catch (parseErr: any) {
              console.log(
                `  ⚠ Skipped ${target.name}: invalid JSON in ${target.configPath} (${parseErr.message}). Fix the file manually to avoid overwriting existing MCP servers.`
              );
              continue;
            }
            if (!isPlainObject(parsed)) {
              console.log(
                `  ⚠ Skipped ${target.name}: expected JSON object in ${target.configPath}.`
              );
              continue;
            }
            config = parsed;
          }
        } else {
          fs.mkdirSync(parentDir, { recursive: true });
        }

        if (!isPlainObject(config.mcpServers)) {
          config.mcpServers = {};
        }

        config.mcpServers["ffmpeg"] = buildServerEntry();

        fs.writeFileSync(target.configPath, JSON.stringify(config, null, 2) + "\n", "utf8");
        console.log(`  ✓ Configured ${target.name} at:\n    ${target.configPath}`);
        configuredCount++;
      } catch (err: any) {
        console.log(`  ⚠ Could not write config for ${target.name}: ${err.message}`);
      }
    }
  }

  if (configuredCount === 0) {
    console.log("No existing AI client directories detected. Creating standard Claude Desktop configuration snippet:");
    const sampleConfig = {
      mcpServers: {
        ffmpeg: buildServerEntry(),
      },
    };
    console.log(JSON.stringify(sampleConfig, null, 2));
    console.log("\nAdd this block to your Claude Desktop, Cursor, Windsurf, or Antigravity configuration.");
  } else {
    console.log(`\n🎉 Successfully configured ${configuredCount} AI client(s)!`);
    console.log("Please restart your AI app (Claude Desktop / Cursor / Windsurf / Antigravity) to activate 20 FFmpeg tools.\n");
  }
}

if (process.argv[1] && path.basename(process.argv[1]) === "setup.js") {
  runSetupCli().catch(console.error);
}
