import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CleanContextConfig, expandHome } from "./config.js";
import { readOpencodeLive } from "./opencode.js";

export type AgentRole = "orchestrator" | "solo" | "worker";
export type ClientKind = "antigravity" | "claude" | "codex" | "opencode" | "unknown";

export interface TelemetrySnapshot {
  client: ClientKind;
  sessionId?: string;
  conversationId?: string;
  cwd?: string;
  modelId?: string;
  modelDisplayName?: string;
  usedPercentage: number;
  totalInputTokens?: number;
  totalOutputTokens?: number;
  contextWindowSize?: number;
  updatedAt: number;
  source: string;
}

export interface ContextStatusResult {
  role: AgentRole;
  limitPercent: number;
  usedPercent: number | null;
  remainingBudgetPercent: number | null;
  status: "ok" | "warning" | "limit_reached" | "unknown";
  requiredAction: "none" | "spawn_worker" | "handoff";
  mustSpawnWorker: boolean;
  recommendedAction: string;
  snapshot: TelemetrySnapshot | null;
}

function normalizePath(p?: string): string {
  if (!p) return "";
  return path.resolve(p).replace(/\\/g, "/").toLowerCase();
}

function readJsonFile(filePath: string): Record<string, unknown> | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function readUnifiedTelemetry(telemetryDir: string): TelemetrySnapshot[] {
  const dir = process.env.CLEAN_CONTEXT_TELEMETRY_DIR || expandHome(telemetryDir);
  if (!fs.existsSync(dir)) return [];

  const snapshots: TelemetrySnapshot[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const fullPath = path.join(dir, entry.name);
    const data = readJsonFile(fullPath);
    if (!data || typeof data.usedPercentage !== "number") continue;

    snapshots.push({
      client: (data.client as ClientKind) || "unknown",
      sessionId: typeof data.sessionId === "string" ? data.sessionId : undefined,
      conversationId: typeof data.conversationId === "string" ? data.conversationId : undefined,
      cwd: typeof data.cwd === "string" ? data.cwd : undefined,
      modelId: typeof data.modelId === "string" ? data.modelId : undefined,
      modelDisplayName:
        typeof data.modelDisplayName === "string" ? data.modelDisplayName : undefined,
      usedPercentage: data.usedPercentage,
      totalInputTokens:
        typeof data.totalInputTokens === "number" ? data.totalInputTokens : undefined,
      totalOutputTokens:
        typeof data.totalOutputTokens === "number" ? data.totalOutputTokens : undefined,
      contextWindowSize:
        typeof data.contextWindowSize === "number" ? data.contextWindowSize : undefined,
      updatedAt:
        typeof data.updatedAt === "number"
          ? data.updatedAt
          : fs.statSync(fullPath).mtimeMs,
      source: fullPath,
    });
  }
  return snapshots;
}

function readAntigravityFallback(): TelemetrySnapshot[] {
  const agyDir = path.join(os.homedir(), ".gemini", "antigravity-cli");
  if (!fs.existsSync(agyDir)) return [];

  const snapshots: TelemetrySnapshot[] = [];
  for (const entry of fs.readdirSync(agyDir, { withFileTypes: true })) {
    if (
      !entry.isFile() ||
      !entry.name.startsWith("statusline-") ||
      !entry.name.endsWith(".json") ||
      entry.name === "statusline-quota.json"
    ) {
      continue;
    }
    const fullPath = path.join(agyDir, entry.name);
    const data = readJsonFile(fullPath);
    if (!data) continue;

    const cw = data.context_window as Record<string, unknown> | undefined;
    if (!cw || typeof cw.used_percentage !== "number") continue;

    const model = data.model as Record<string, unknown> | undefined;
    const ws = data.workspace as Record<string, unknown> | undefined;

    snapshots.push({
      client: "antigravity",
      sessionId: typeof data.session_id === "string" ? data.session_id : undefined,
      conversationId:
        typeof data.conversation_id === "string" ? data.conversation_id : undefined,
      cwd:
        (typeof data.cwd === "string" ? data.cwd : undefined) ||
        (typeof ws?.current_dir === "string" ? ws.current_dir : undefined),
      modelId: typeof model?.id === "string" ? model.id : undefined,
      modelDisplayName:
        typeof model?.display_name === "string" ? model.display_name : undefined,
      usedPercentage: cw.used_percentage,
      totalInputTokens:
        typeof cw.total_input_tokens === "number" ? cw.total_input_tokens : undefined,
      totalOutputTokens:
        typeof cw.total_output_tokens === "number" ? cw.total_output_tokens : undefined,
      contextWindowSize:
        typeof cw.context_window_size === "number" ? cw.context_window_size : undefined,
      updatedAt: fs.statSync(fullPath).mtimeMs,
      source: fullPath,
    });
  }
  return snapshots;
}

function estimateCodexContextWindow(model?: string): number {
  const m = (model || "").toLowerCase();
  if (m.includes("gpt-5") || m.includes("o3") || m.includes("o4")) return 400000;
  if (m.includes("codex")) return 200000;
  return 200000;
}

function readCodexFallback(): TelemetrySnapshot[] {
  const dbPath = path.join(os.homedir(), ".codex", "state_5.sqlite");
  if (!fs.existsSync(dbPath)) return [];

  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        "SELECT id, cwd, tokens_used, model, updated_at_ms, updated_at FROM threads WHERE tokens_used IS NOT NULL ORDER BY COALESCE(updated_at_ms, updated_at * 1000) DESC LIMIT 10"
      )
      .all() as Array<{
      id: string;
      cwd: string | null;
      tokens_used: number | null;
      model: string | null;
      updated_at_ms: number | null;
      updated_at: number | null;
    }>;
    db.close();

    return rows
      .filter((r) => typeof r.tokens_used === "number")
      .map((r) => {
        const windowSize = estimateCodexContextWindow(r.model ?? undefined);
        const usedPct = Math.min(100, ((r.tokens_used ?? 0) / windowSize) * 100);
        return {
          client: "codex" as const,
          sessionId: r.id,
          cwd: r.cwd ?? undefined,
          modelId: r.model ?? undefined,
          usedPercentage: usedPct,
          totalInputTokens: r.tokens_used ?? undefined,
          contextWindowSize: windowSize,
          updatedAt: r.updated_at_ms ?? (r.updated_at ? r.updated_at * 1000 : Date.now()),
          source: dbPath,
        };
      });
  } catch {
    return [];
  }
}

export async function findBestSnapshot(
  config: CleanContextConfig,
  opts: { sessionId?: string; cwd?: string; client?: ClientKind }
): Promise<TelemetrySnapshot | null> {
  const wantsOpencode =
    !opts.client || opts.client === "opencode" || opts.client === "unknown";
  const live = wantsOpencode
    ? await readOpencodeLive({ sessionId: opts.sessionId, cwd: opts.cwd })
    : [];

  const all = [
    ...live,
    ...readUnifiedTelemetry(config.telemetryDir),
    ...readAntigravityFallback(),
    ...readCodexFallback(),
  ];

  const filteredByClient =
    opts.client && opts.client !== "unknown"
      ? all.filter((s) => s.client === opts.client)
      : all;
  const pool = filteredByClient.length > 0 ? filteredByClient : all;

  if (pool.length === 0) return null;

  if (opts.sessionId) {
    const exact = pool
      .filter(
        (s) => s.sessionId === opts.sessionId || s.conversationId === opts.sessionId
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);
    if (exact.length > 0) return exact[0];
  }

  if (opts.cwd) {
    const targetCwd = normalizePath(opts.cwd);
    const byCwd = pool
      .filter((s) => normalizePath(s.cwd) === targetCwd)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    if (byCwd.length > 0) return byCwd[0];
  }

  return pool.sort((a, b) => b.updatedAt - a.updatedAt)[0];
}

export async function getContextStatus(
  config: CleanContextConfig,
  opts: {
    role?: AgentRole;
    sessionId?: string;
    cwd?: string;
    client?: ClientKind;
  }
): Promise<ContextStatusResult> {
  const envRole = process.env.CLEAN_CONTEXT_ROLE as AgentRole | undefined;
  const role: AgentRole = opts.role || envRole || "solo";
  const limitPercent =
    role === "worker" ? config.worker.maxContextPercent : config.orchestrator.maxContextPercent;

  const snapshot = await findBestSnapshot(config, {
    sessionId: opts.sessionId || process.env.CLEAN_CONTEXT_SESSION_ID,
    cwd: opts.cwd || process.cwd(),
    client: opts.client,
  });

  if (!snapshot) {
    return {
      role,
      limitPercent,
      usedPercent: null,
      remainingBudgetPercent: null,
      status: "unknown",
      requiredAction: "none",
      mustSpawnWorker: false,
      recommendedAction:
        "No statusline telemetry found yet for this session. Proceed carefully and ensure statusline hooks are installed.",
      snapshot: null,
    };
  }

  const usedPercent = Number(snapshot.usedPercentage.toFixed(2));
  const remainingBudgetPercent = Number(Math.max(0, limitPercent - usedPercent).toFixed(2));
  const warningThreshold = limitPercent * 0.8;

  let status: ContextStatusResult["status"] = "ok";
  let requiredAction: ContextStatusResult["requiredAction"] = "none";
  let mustSpawnWorker = false;
  let recommendedAction = `Context at ${usedPercent}% (limit ${limitPercent}% for ${role}). Safe to continue.`;

  if (usedPercent >= limitPercent) {
    status = "limit_reached";
    if (role === "worker") {
      requiredAction = "handoff";
      recommendedAction = `LIMIT REACHED (${usedPercent}% >= ${limitPercent}%). Stop new work immediately, summarize your progress/files touched, and exit cleanly.`;
    } else {
      requiredAction = "spawn_worker";
      mustSpawnWorker = true;
      recommendedAction = `LIMIT REACHED (${usedPercent}% >= ${limitPercent}%). Create a subagent now: call herdr_spawn with worker.model and a prompt containing the exact next step. Then call create_handoff and stop starting new work in this session.`;
    }
  } else if (usedPercent >= warningThreshold) {
    status = "warning";
    requiredAction = "handoff";
    recommendedAction = `Approaching ${role} limit (${usedPercent}% / ${limitPercent}%). Wrap up the current atomic step and prepare the handoff; at the limit you must spawn a worker.`;
  }

  return {
    role,
    limitPercent,
    usedPercent,
    remainingBudgetPercent,
    status,
    requiredAction,
    mustSpawnWorker,
    recommendedAction,
    snapshot,
  };
}
