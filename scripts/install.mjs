import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const home = os.homedir();

const distEntry = path.join(repoRoot, "dist", "index.js").replace(/\\/g, "/");
const telemetryHelperSource = path
  .join(repoRoot, "scripts", "statusline-telemetry.cjs")
  .replace(/\\/g, "/");
const telemetryHelper = path
  .join(home, ".clean-context", "statusline-telemetry.cjs")
  .replace(/\\/g, "/");

const localMode = process.env.CLEAN_CONTEXT_INSTALL_LOCAL === "1";
const mcpCommand = localMode ? "node" : "npx";
const mcpArgs = localMode ? [distEntry] : ["-y", "clean-context-mcp@latest"];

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
  const marker = "// clean-context-telemetry";
  const hookLine = `${marker}\ntry { require(${JSON.stringify(telemetryHelper)}).writeTelemetry(${JSON.stringify(clientName)}, d); } catch {}`;

  if (src.includes(marker)) {
    const next = src.replace(
      /\/\/ clean-context-telemetry\r?\ntry \{ require\([^\n]+\)\.writeTelemetry\([^\n]+\); \} catch \{\}/,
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
  const dir = path.join(home, ".clean-context");
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(telemetryHelperSource, telemetryHelper);
  const cfgPath = path.join(dir, "config.json");
  if (fs.existsSync(cfgPath)) return { path: cfgPath, status: "exists", telemetryHelper };
  fs.copyFileSync(path.join(repoRoot, "config.default.json"), cfgPath);
  return { path: cfgPath, status: "created", telemetryHelper };
}

function installAntigravityPlugin() {
  const targetDir = path.join(home, ".gemini", "config", "plugins", "clean-context");
  fs.mkdirSync(path.join(targetDir, "rules"), { recursive: true });
  fs.copyFileSync(
    path.join(repoRoot, "plugins", "clean-context", "plugin.json"),
    path.join(targetDir, "plugin.json")
  );
  // Root AGENTS.md is the single source of truth (the plugins/ copy is kept
  // in sync by scripts/sync-assets.mjs for manual installs).
  fs.copyFileSync(
    path.join(repoRoot, "AGENTS.md"),
    path.join(targetDir, "rules", "AGENTS.md")
  );
  const mcpCfg = {
    mcpServers: {
      "clean-context": {
        command: mcpCommand,
        args: mcpArgs,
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
    data.mcpServers["clean-context"] = {
      command: mcpCommand,
      args: mcpArgs,
    };
    fs.writeFileSync(claudeJsonPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  }

  const claudeMdPath = path.join(home, ".claude", "CLAUDE.md");
  const mdStatus = upsertMarkedBlock(
    claudeMdPath,
    "<!-- clean-context:start -->",
    "<!-- clean-context:end -->",
    rulesText
  );

  return { claudeJsonPath, claudeMdPath, mdStatus };
}

function installCodexGlobal(rulesText) {
  const codexTomlPath = path.join(home, ".codex", "config.toml");
  const tomlBlock = [
    "[mcp_servers.clean-context]",
    `command = ${JSON.stringify(mcpCommand)}`,
    `args = [${mcpArgs.map((arg) => JSON.stringify(arg)).join(", ")}]`,
  ].join("\n");

  const tomlStatus = upsertMarkedBlock(
    codexTomlPath,
    "# clean-context:start",
    "# clean-context:end",
    tomlBlock
  );

  const codexAgentsPath = path.join(home, ".codex", "AGENTS.md");
  const mdStatus = upsertMarkedBlock(
    codexAgentsPath,
    "<!-- clean-context:start -->",
    "<!-- clean-context:end -->",
    rulesText
  );

  return { codexTomlPath, tomlStatus, codexAgentsPath, mdStatus };
}

function installOpencode() {
  let configPath = path.join(home, ".config", "opencode", "opencode.jsonc");
  if (!fs.existsSync(configPath)) {
    configPath = path.join(home, ".config", "opencode", "opencode.json");
  }
  if (!fs.existsSync(configPath)) {
    return "skipped (not found)";
  }

  const src = fs.readFileSync(configPath, "utf8");
  if (src.includes('"clean-context"')) {
    return "exists";
  }

  const marker = /("mcp"\s*:\s*\{\s*"servers"\s*:\s*\{)/;
  if (!marker.test(src)) {
    return "skipped (no mcp.servers)";
  }

  const commandArray = [mcpCommand, ...mcpArgs]
    .map((value) => JSON.stringify(value))
    .join(", ");
  const block = [
    '"clean-context": {',
    '  "type": "local",',
    `  "command": [${commandArray}],`,
    '  "protocol": "legacy"',
    "},",
  ].join("\n");
  const next = src.replace(marker, `$1\n      ${block.replace(/\n/g, "\n      ")}`);
  backupFile(configPath);
  fs.writeFileSync(configPath, next, "utf8");
  return "configured";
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
  opencode: installOpencode(),
};

console.log(JSON.stringify(report, null, 2));
