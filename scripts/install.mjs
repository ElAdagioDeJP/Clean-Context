import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const home = os.homedir();

const distEntry = path.join(repoRoot, "dist", "index.js").replace(/\\/g, "/");
const telemetryHelper = path
  .join(repoRoot, "scripts", "statusline-telemetry.cjs")
  .replace(/\\/g, "/");

function backupFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const bak = `${filePath}.bak-${ts}`;
  fs.copyFileSync(filePath, bak);
  return bak;
}

function upsertMarkedBlock(filePath, startMarker, endMarker, blockBody) {
  const existing = fs.existsSync(filePath)
    ? fs.readFileSync(filePath, "utf8")
    : "";
  const fullBlock = `${startMarker}\n${blockBody.trim()}\n${endMarker}\n`;
  if (existing.includes(startMarker) && existing.includes(endMarker)) {
    const re = new RegExp(`${startMarker}[\\s\\S]*?${endMarker}\\r?\\n?`, "m");
    const next = existing.replace(re, fullBlock);
    if (next !== existing) {
      backupFile(filePath);
      fs.writeFileSync(filePath, next, "utf8");
    }
    return "updated";
  }
  backupFile(filePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const prefix = existing && !existing.endsWith("\n") ? existing + "\n\n" : existing ? existing + "\n" : "";
  fs.writeFileSync(filePath, prefix + fullBlock, "utf8");
  return "appended";
}

function patchStatusline(filePath, clientName) {
  if (!fs.existsSync(filePath)) {
    return `skipped (not found: ${filePath})`;
  }
  const src = fs.readFileSync(filePath, "utf8");
  const marker = "// context-clean-telemetry";
  const hookLine = `${marker}\ntry { require(${JSON.stringify(telemetryHelper)}).writeTelemetry(${JSON.stringify(clientName)}, d); } catch {}`;

  if (src.includes(marker)) {
    const next = src.replace(
      /\/\/ context-clean-telemetry\r?\ntry \{ require\([^\n]+\)\.writeTelemetry\([^\n]+\); \} catch \{\}/,
      hookLine
    );
    if (next !== src) {
      backupFile(filePath);
      fs.writeFileSync(filePath, next, "utf8");
      return "updated";
    }
    return "already-installed";
  }

  const anchor = "const d = readStdin();";
  if (!src.includes(anchor)) {
    return `skipped (anchor '${anchor}' not found)`;
  }
  backupFile(filePath);
  const next = src.replace(anchor, `${anchor}\n${hookLine}`);
  fs.writeFileSync(filePath, next, "utf8");
  return "installed";
}

function installGlobalConfig() {
  const cfgPath = path.join(home, ".context-clean", "config.json");
  if (fs.existsSync(cfgPath)) return { path: cfgPath, status: "exists" };
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, "config.default.json"), cfgPath);
  return { path: cfgPath, status: "created" };
}

function installAntigravityPlugin() {
  const targetDir = path.join(home, ".gemini", "config", "plugins", "context-clean");
  fs.mkdirSync(path.join(targetDir, "rules"), { recursive: true });
  fs.copyFileSync(
    path.join(repoRoot, "plugins", "context-clean", "plugin.json"),
    path.join(targetDir, "plugin.json")
  );
  fs.copyFileSync(
    path.join(repoRoot, "plugins", "context-clean", "rules", "AGENTS.md"),
    path.join(targetDir, "rules", "AGENTS.md")
  );
  const mcpCfg = {
    mcpServers: {
      "context-clean": {
        command: "node",
        args: [distEntry],
      },
    },
  };
  fs.writeFileSync(
    path.join(targetDir, "mcp_config.json"),
    JSON.stringify(mcpCfg, null, 2) + "\n",
    "utf8"
  );
  return targetDir;
}

function installClaudeGlobal(rulesText) {
  const claudeJsonPath = path.join(home, ".claude.json");
  if (fs.existsSync(claudeJsonPath)) {
    backupFile(claudeJsonPath);
    const data = JSON.parse(fs.readFileSync(claudeJsonPath, "utf8").replace(/^\uFEFF/, ""));
    data.mcpServers = data.mcpServers || {};
    data.mcpServers["context-clean"] = {
      command: "node",
      args: [distEntry],
    };
    fs.writeFileSync(claudeJsonPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  }

  const claudeMdPath = path.join(home, ".claude", "CLAUDE.md");
  const mdStatus = upsertMarkedBlock(
    claudeMdPath,
    "<!-- context-clean:start -->",
    "<!-- context-clean:end -->",
    rulesText
  );

  return { claudeJsonPath, claudeMdPath, mdStatus };
}

function installCodexGlobal(rulesText) {
  const codexTomlPath = path.join(home, ".codex", "config.toml");
  const tomlBlock = [
    "[mcp_servers.context-clean]",
    `command = "node"`,
    `args = ["${distEntry}"]`,
  ].join("\n");

  const tomlStatus = upsertMarkedBlock(
    codexTomlPath,
    "# context-clean:start",
    "# context-clean:end",
    tomlBlock
  );

  const codexAgentsPath = path.join(home, ".codex", "AGENTS.md");
  const mdStatus = upsertMarkedBlock(
    codexAgentsPath,
    "<!-- context-clean:start -->",
    "<!-- context-clean:end -->",
    rulesText
  );

  return { codexTomlPath, tomlStatus, codexAgentsPath, mdStatus };
}

const rulesText = fs.readFileSync(path.join(repoRoot, "AGENTS.md"), "utf8");

const report = {
  globalConfig: installGlobalConfig(),
  statuslines: {
    antigravity: patchStatusline(
      path.join(home, ".gemini", "antigravity-cli", "statusline.js"),
      "antigravity"
    ),
    claude: patchStatusline(
      path.join(home, ".claude", "statusline.js"),
      "claude"
    ),
  },
  antigravityPlugin: installAntigravityPlugin(),
  claudeGlobal: installClaudeGlobal(rulesText),
  codexGlobal: installCodexGlobal(rulesText),
};

console.log(JSON.stringify(report, null, 2));
