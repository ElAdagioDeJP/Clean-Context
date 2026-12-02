import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TelemetrySnapshot } from "./telemetry.js";

/**
 * Live context telemetry for OpenCode.
 *
 * OpenCode has no statusline script that writes a telemetry file, but it runs a
 * local HTTP API and exposes the same numbers the TUI renders in its statusline
 * (`182.7K (18%)`). The bridge below reads them on demand instead of relying on a
 * hook:
 *
 *   1. service discovery  -> ~/.local/state/opencode/service.json (url + password)
 *   2. session resolution -> ?directory=<cwd>
 *   3. context used       -> tokens.input + tokens.cache.read of the last finished
 *                            assistant message, divided by the model's limit.context
 *
 * The result is a normal TelemetrySnapshot, so every consumer of
 * get_context_status keeps working unchanged.
 */

interface OpencodeService {
  url: string;
  password?: string;
}

interface OpencodeTokens {
  input?: number;
  output?: number;
  reasoning?: number;
  cache?: { read?: number; write?: number };
}

interface OpencodeSession {
  id: string;
  model?: { id?: string; providerID?: string; variant?: string };
  time?: { created?: number; updated?: number };
  location?: { directory?: string };
}

interface OpencodeMessage {
  type?: string;
  finish?: string;
  tokens?: OpencodeTokens;
  time?: { created?: number; completed?: number };
}

const REQUEST_TIMEOUT_MS = 2000;
const SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const MODEL_CACHE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_CONTEXT_WINDOW = 200_000;

let modelCache: { url: string; at: number; sizes: Map<string, number> } | null = null;

function normalizePath(p?: string): string {
  if (!p) return "";
  return path.resolve(p).replace(/\\/g, "/").toLowerCase();
}

function readOpencodeService(): OpencodeService | null {
  const candidates = [
    path.join(os.homedir(), ".local", "state", "opencode", "service.json"),
    path.join(os.homedir(), ".config", "opencode", "service.json"),
  ];

  for (const file of candidates) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as {
        url?: unknown;
        password?: unknown;
      };
      if (typeof raw.url === "string" && raw.url.length > 0) {
        return {
          url: raw.url.replace(/\/$/, ""),
          password: typeof raw.password === "string" ? raw.password : undefined,
        };
      }
    } catch {
      // try the next candidate
    }
  }
  return null;
}

async function apiGet<T>(service: OpencodeService, pathname: string): Promise<T | null> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (service.password) {
    headers.authorization =
      "Basic " + Buffer.from(`opencode:${service.password}`).toString("base64");
  }

  try {
    const res = await fetch(`${service.url}${pathname}`, {
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: unknown };
    return (body.data ?? body) as T;
  } catch {
    return null;
  }
}

async function loadContextWindows(service: OpencodeService): Promise<Map<string, number>> {
  if (
    modelCache &&
    modelCache.url === service.url &&
    Date.now() - modelCache.at < MODEL_CACHE_TTL_MS
  ) {
    return modelCache.sizes;
  }

  const sizes = new Map<string, number>();
  const models = await apiGet<Array<Record<string, unknown>>>(service, "/api/model");
  if (Array.isArray(models)) {
    for (const entry of models) {
      const providerID = typeof entry.providerID === "string" ? entry.providerID : undefined;
      const modelID =
        typeof entry.modelID === "string"
          ? entry.modelID
          : typeof entry.id === "string"
            ? entry.id
            : undefined;
      const limit = entry.limit as { context?: unknown } | undefined;
      const context = typeof limit?.context === "number" ? limit.context : undefined;
      if (providerID && modelID && context) {
        sizes.set(`${providerID}/${modelID}`, context);
      }
    }
  }

  modelCache = { url: service.url, at: Date.now(), sizes };
  return sizes;
}

async function resolveSession(
  service: OpencodeService,
  opts: { sessionId?: string; cwd?: string }
): Promise<OpencodeSession | null> {
  if (opts.sessionId) {
    return apiGet<OpencodeSession>(service, `/api/session/${encodeURIComponent(opts.sessionId)}`);
  }
  if (!opts.cwd) return null;

  const directory = encodeURIComponent(opts.cwd);
  const sessions = await apiGet<OpencodeSession[]>(
    service,
    `/api/session?directory=${directory}&limit=10&order=desc`
  );
  if (!Array.isArray(sessions) || sessions.length === 0) return null;

  const target = normalizePath(opts.cwd);
  return sessions.find((s) => normalizePath(s.location?.directory) === target) ?? sessions[0];
}

async function lastMeasuredTokens(
  service: OpencodeService,
  sessionId: string
): Promise<{ tokens: OpencodeTokens; at: number } | null> {
  const messages = await apiGet<OpencodeMessage[]>(
    service,
    `/api/session/${encodeURIComponent(sessionId)}/message?limit=8&order=desc`
  );
  if (!Array.isArray(messages)) return null;

  for (const message of messages) {
    if (message.type !== "assistant") continue;
    const tokens = message.tokens;
    if (!tokens) continue;
    const at = message.time?.completed ?? message.time?.created ?? Date.now();
    return { tokens, at };
  }
  return null;
}

/**
 * Returns a snapshot for the OpenCode session that owns `opts.cwd` (or the exact
 * `opts.sessionId`). Returns an empty array when OpenCode is not running, the
 * session is stale, or the API is unreachable: callers fall back to the
 * file-based telemetry sources.
 */
export async function readOpencodeLive(opts: {
  sessionId?: string;
  cwd?: string;
}): Promise<TelemetrySnapshot[]> {
  const service = readOpencodeService();
  if (!service) return [];

  const session = await resolveSession(service, opts);
  if (!session?.id) return [];

  const measured = await lastMeasuredTokens(service, session.id);
  if (!measured) return [];

  const updatedAt = session.time?.updated ?? measured.at;
  if (Date.now() - updatedAt > SESSION_MAX_AGE_MS) return [];

  const windows = await loadContextWindows(service);
  const modelKey = `${session.model?.providerID ?? ""}/${session.model?.id ?? ""}`;
  const contextWindowSize = windows.get(modelKey) ?? DEFAULT_CONTEXT_WINDOW;

  const input = measured.tokens.input ?? 0;
  const cacheRead = measured.tokens.cache?.read ?? 0;
  const usedTokens = input + cacheRead;

  return [
    {
      client: "opencode",
      sessionId: session.id,
      cwd: session.location?.directory,
      modelId: session.model?.id,
      modelDisplayName: session.model?.id,
      usedPercentage: Math.min(100, (usedTokens / contextWindowSize) * 100),
      totalInputTokens: input,
      totalOutputTokens: measured.tokens.output ?? 0,
      contextWindowSize,
      updatedAt,
      source: `${service.url}/api/session/${session.id}`,
    },
  ];
}
