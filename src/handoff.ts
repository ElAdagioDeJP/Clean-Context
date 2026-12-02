import fs from "node:fs";
import path from "node:path";
import { CleanContextConfig, expandHome } from "./config.js";

export interface HandoffInput {
  summary: string;
  decisions?: string[];
  filesTouched?: string[];
  nextStep: string;
  role?: string;
  contextUsedPercent?: number;
  activeWorkers?: string[];
  notes?: string;
}

export function resolveHandoffDir(config: CleanContextConfig, cwd?: string): string {
  const baseCwd = cwd ? path.resolve(cwd) : process.cwd();
  const expanded = expandHome(config.handoffDir);
  return path.isAbsolute(expanded) ? expanded : path.resolve(baseCwd, expanded);
}

function formatTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

export function createHandoff(
  config: CleanContextConfig,
  input: HandoffInput,
  cwd?: string
): { filePath: string; latestPath: string; createdAt: string; content: string } {
  const dir = resolveHandoffDir(config, cwd);
  fs.mkdirSync(dir, { recursive: true });

  const now = new Date();
  const createdAt = now.toISOString();
  const fileName = `handoff-${formatTimestamp(now)}.md`;
  const filePath = path.join(dir, fileName);
  const latestPath = path.join(dir, "LATEST.md");
  const resolvedCwd = cwd ? path.resolve(cwd) : process.cwd();

  const decisions = input.decisions?.length
    ? input.decisions.map((d) => `- ${d}`).join("\n")
    : "- (None recorded)";
  const files = input.filesTouched?.length
    ? input.filesTouched.map((f) => `- \`${f}\``).join("\n")
    : "- (None recorded)";
  const workers = input.activeWorkers?.length
    ? input.activeWorkers.map((w) => `- ${w}`).join("\n")
    : "- (None)";

  const content = [
    "---",
    `created_at: ${createdAt}`,
    `role: ${input.role || process.env.CLEAN_CONTEXT_ROLE || "solo"}`,
    `context_used_percent: ${input.contextUsedPercent ?? "unknown"}`,
    `cwd: ${resolvedCwd}`,
    `source_file: ${fileName}`,
    "---",
    "",
    "# Clean-Context Handoff",
    "",
    "## Summary",
    input.summary.trim(),
    "",
    "## Key Decisions",
    decisions,
    "",
    "## Files Touched",
    files,
    "",
    "## Active Workers",
    workers,
    "",
    "## Exact Next Step",
    input.nextStep.trim(),
    ...(input.notes ? ["", "## Additional Notes", input.notes.trim()] : []),
    "",
  ].join("\n");

  fs.writeFileSync(filePath, content, "utf8");
  fs.writeFileSync(latestPath, content, "utf8");

  return { filePath, latestPath, createdAt, content };
}

export function readHandoff(
  config: CleanContextConfig,
  fileName?: string,
  cwd?: string
): {
  found: boolean;
  filePath: string | null;
  content: string | null;
  availableFiles: string[];
} {
  const dir = resolveHandoffDir(config, cwd);
  if (!fs.existsSync(dir)) {
    return { found: false, filePath: null, content: null, availableFiles: [] };
  }

  const availableFiles = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".md"))
    .map((e) => e.name)
    .sort()
    .reverse();

  let targetPath: string | null = null;
  if (fileName) {
    targetPath = path.isAbsolute(fileName) ? fileName : path.join(dir, fileName);
  } else if (availableFiles.includes("LATEST.md")) {
    targetPath = path.join(dir, "LATEST.md");
  } else if (availableFiles.length > 0) {
    targetPath = path.join(dir, availableFiles[0]);
  }

  if (!targetPath || !fs.existsSync(targetPath)) {
    return { found: false, filePath: null, content: null, availableFiles };
  }

  return {
    found: true,
    filePath: targetPath,
    content: fs.readFileSync(targetPath, "utf8"),
    availableFiles,
  };
}
