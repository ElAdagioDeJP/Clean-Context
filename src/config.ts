import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface OrchestratorConfig {
  maxContextPercent: number;
  model: string;
}

export interface WorkerConfig {
  maxContextPercent: number;
  kind: string;
  model: string;
  modelFlag: string;
}

export interface ContextCleanConfig {
  orchestrator: OrchestratorConfig;
  worker: WorkerConfig;
  handoffDir: string;
  telemetryDir: string;
}

export const DEFAULT_CONFIG: ContextCleanConfig = {
  orchestrator: {
    maxContextPercent: 50,
    model: "claude-opus-4-5",
  },
  worker: {
    maxContextPercent: 25,
    kind: "opencode",
    model: "opencode-go/deepseek-v4.1-flash#max",
    modelFlag: "-m",
  },
  handoffDir: ".agents/handoff/",
  telemetryDir: "~/.context-clean/telemetry/",
};

export function expandHome(inputPath: string): string {
  if (inputPath === "~") return os.homedir();
  if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export function getContextCleanHome(): string {
  return process.env.CONTEXT_CLEAN_HOME || path.join(os.homedir(), ".context-clean");
}

export function getGlobalConfigPath(): string {
  return process.env.CONTEXT_CLEAN_CONFIG || path.join(getContextCleanHome(), "config.json");
}

export function getProjectConfigPath(cwd: string): string {
  return path.join(cwd, ".agents", "context-clean.json");
}

function readJsonSafe<T>(filePath: string): Partial<T> | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(raw) as Partial<T>;
  } catch {
    return null;
  }
}

function mergeConfig(
  base: ContextCleanConfig,
  override?: Partial<ContextCleanConfig> | null
): ContextCleanConfig {
  if (!override) return structuredClone(base);
  return {
    orchestrator: {
      ...base.orchestrator,
      ...(override.orchestrator ?? {}),
    },
    worker: {
      ...base.worker,
      ...(override.worker ?? {}),
    },
    handoffDir: override.handoffDir ?? base.handoffDir,
    telemetryDir: override.telemetryDir ?? base.telemetryDir,
  };
}

export function ensureGlobalConfig(): ContextCleanConfig {
  const globalPath = getGlobalConfigPath();
  const existing = readJsonSafe<ContextCleanConfig>(globalPath);
  if (existing) {
    return mergeConfig(DEFAULT_CONFIG, existing);
  }
  fs.mkdirSync(path.dirname(globalPath), { recursive: true });
  fs.writeFileSync(globalPath, JSON.stringify(DEFAULT_CONFIG, null, 2) + "\n", "utf8");
  return structuredClone(DEFAULT_CONFIG);
}

export function loadConfig(cwd?: string): {
  config: ContextCleanConfig;
  globalPath: string;
  projectPath: string | null;
  hasProjectOverride: boolean;
} {
  const globalPath = getGlobalConfigPath();
  const base = ensureGlobalConfig();
  const resolvedCwd = cwd ? path.resolve(cwd) : process.cwd();
  const projectPath = getProjectConfigPath(resolvedCwd);
  const projectOverride = readJsonSafe<ContextCleanConfig>(projectPath);

  return {
    config: mergeConfig(base, projectOverride),
    globalPath,
    projectPath,
    hasProjectOverride: projectOverride !== null,
  };
}

export interface ConfigPatch {
  orchestrator?: Partial<OrchestratorConfig>;
  worker?: Partial<WorkerConfig>;
  handoffDir?: string;
  telemetryDir?: string;
}

export function updateConfig(
  patch: ConfigPatch,
  scope: "global" | "project" = "global",
  cwd?: string
): { config: ContextCleanConfig; savedTo: string } {
  const targetPath =
    scope === "project"
      ? getProjectConfigPath(cwd ? path.resolve(cwd) : process.cwd())
      : getGlobalConfigPath();

  const currentFile = readJsonSafe<ContextCleanConfig>(targetPath);
  const base = scope === "global" ? ensureGlobalConfig() : ({} as Partial<ContextCleanConfig>);

  const nextToSave: ConfigPatch =
    scope === "global"
      ? mergeConfig(base as ContextCleanConfig, {
          ...currentFile,
          ...patch,
          orchestrator: {
            ...(currentFile?.orchestrator ?? {}),
            ...(patch.orchestrator ?? {}),
          } as OrchestratorConfig,
          worker: {
            ...(currentFile?.worker ?? {}),
            ...(patch.worker ?? {}),
          } as WorkerConfig,
        })
      : {
          ...currentFile,
          ...patch,
          ...(patch.orchestrator
            ? {
                orchestrator: {
                  ...(currentFile?.orchestrator ?? {}),
                  ...patch.orchestrator,
                },
              }
            : {}),
          ...(patch.worker
            ? {
                worker: {
                  ...(currentFile?.worker ?? {}),
                  ...patch.worker,
                },
              }
            : {}),
        };

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, JSON.stringify(nextToSave, null, 2) + "\n", "utf8");

  const loaded = loadConfig(cwd);
  return { config: loaded.config, savedTo: targetPath };
}
