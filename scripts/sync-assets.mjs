// Single-source sync: package.json version -> every manifest, root AGENTS.md
// and root skill -> the copies shipped inside plugins/clean-context/ (agy + Codex).
// Run manually (`pnpm sync-assets`) or automatically via `prepack` before publish.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
const version = pkg.version;
if (!version) throw new Error("package.json has no version");

let changed = 0;

function writeIfChanged(filePath, content) {
  const prev = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : null;
  if (prev === content) return;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
  console.log(`sync-assets: updated ${path.relative(repoRoot, filePath)}`);
  changed++;
}

function syncJsonVersion(relPath, apply) {
  const filePath = path.join(repoRoot, relPath);
  const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
  apply(data);
  writeIfChanged(filePath, JSON.stringify(data, null, 2) + "\n");
}

// 1. Version everywhere (package.json is the single source of truth)
syncJsonVersion("server.json", (d) => {
  d.version = version;
  for (const p of d.packages ?? []) p.version = version;
});
syncJsonVersion(".claude-plugin/plugin.json", (d) => {
  d.version = version;
});
syncJsonVersion(path.join("plugins", "clean-context", ".codex-plugin", "plugin.json"), (d) => {
  d.version = version;
});

// src/index.ts: McpServer version constant
const indexTs = path.join(repoRoot, "src", "index.ts");
const indexSrc = fs.readFileSync(indexTs, "utf8");
const indexNext = indexSrc.replace(/version:\s*"[^"]+"/, `version: "${version}"`);
writeIfChanged(indexTs, indexNext);

// 2. Root AGENTS.md is canonical -> agy plugin rules copy
writeIfChanged(
  path.join(repoRoot, "plugins", "clean-context", "rules", "AGENTS.md"),
  fs.readFileSync(path.join(repoRoot, "AGENTS.md"), "utf8")
);

// 3. Root skill is canonical -> Codex/agy plugin skill copy
writeIfChanged(
  path.join(repoRoot, "plugins", "clean-context", "skills", "clean-context", "SKILL.md"),
  fs.readFileSync(path.join(repoRoot, "skills", "clean-context", "SKILL.md"), "utf8")
);

console.log(
  changed === 0
    ? `sync-assets: everything already at v${version}, no changes`
    : `sync-assets: ${changed} file(s) updated -> v${version}`
);
