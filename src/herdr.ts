import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { ContextCleanConfig, getContextCleanHome } from "./config.js";

const execFileAsync = promisify(execFile);

export interface HerdrPane {
  pane_id: string;
  tab_id: string;
  workspace_id: string;
  cwd?: string;
  focused?: boolean;
  agent?: string;
  agent_status?: string;
  terminal_id?: string;
  terminal_title?: string;
}

export interface HerdrAgent {
  name?: string;
  agent?: string;
  agent_status?: string;
  pane_id: string;
  tab_id?: string;
  workspace_id?: string;
  cwd?: string;
}

export interface TrackedWorker {
  name: string;
  paneId: string;
  kind: string;
  model: string;
  cwd: string;
  startedAt: string;
}

function getWorkersFilePath(): string {
  return path.join(getContextCleanHome(), "workers.json");
}

export function loadTrackedWorkers(): TrackedWorker[] {
  try {
    const raw = fs.readFileSync(getWorkersFilePath(), "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TrackedWorker[]) : [];
  } catch {
    return [];
  }
}

export function saveTrackedWorkers(workers: TrackedWorker[]): void {
  const filePath = getWorkersFilePath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(workers, null, 2) + "\n", "utf8");
}

export async function runHerdr(
  args: string[],
  timeoutMs = 30000
): Promise<{ ok: boolean; result: Record<string, unknown> | null; raw: string; error?: string }> {
  try {
    const { stdout, stderr } = await execFileAsync("herdr", args, {
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
    const raw = (stdout || "").trim();
    try {
      const parsed = JSON.parse(raw) as { result?: Record<string, unknown> };
      return { ok: true, result: parsed.result ?? (parsed as Record<string, unknown>), raw };
    } catch {
      return { ok: true, result: null, raw: raw || (stderr || "").trim() };
    }
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const msg = (e.stderr || e.stdout || e.message || String(err)).trim();
    return { ok: false, result: null, raw: msg, error: msg };
  }
}

export function inferKindFromModel(model: string, defaultKind: string): string {
  const m = model.toLowerCase();
  if (m.startsWith("opencode")) return "opencode";
  if (m.includes("claude") || m.includes("anthropic")) return "claude";
  if (m.includes("codex") || m.includes("gpt-")) return "codex";
  if (m.includes("gemini") || m.startsWith("agy")) return "agy";
  return defaultKind || "opencode";
}

function modelArgsForKind(kind: string, model: string, configuredFlag: string): string[] {
  if (!model) return [];
  if (configuredFlag && configuredFlag !== "auto") {
    return [configuredFlag, model];
  }
  if (kind === "claude" || kind === "agy") return ["--model", model];
  return ["-m", model];
}

export async function herdrSpawn(
  config: ContextCleanConfig,
  opts: {
    name: string;
    cwd?: string;
    kind?: string;
    model?: string;
    direction?: "right" | "down";
    paneId?: string;
    prompt?: string;
    wait?: boolean;
    timeoutMs?: number;
  }
): Promise<Record<string, unknown>> {
  const resolvedCwd = opts.cwd ? path.resolve(opts.cwd) : process.cwd();
  const model = opts.model || config.worker.model;
  const kind = opts.kind || inferKindFromModel(model, config.worker.kind);
  const direction = opts.direction || "right";

  if (!opts.paneId && process.env.HERDR_ENV !== "1") {
    return {
      ok: false,
      error:
        "Not running inside a Herdr pane (HERDR_ENV != 1) and no target paneId was provided.",
    };
  }

  const splitArgs = [
    "pane",
    "split",
    ...(opts.paneId ? ["--pane", opts.paneId] : ["--current"]),
    "--direction",
    direction,
    "--cwd",
    resolvedCwd,
    "--no-focus",
    "--env",
    "CONTEXT_CLEAN_ROLE=worker",
    "--env",
    `CONTEXT_CLEAN_WORKER_NAME=${opts.name}`,
  ];

  const splitRes = await runHerdr(splitArgs);
  if (!splitRes.ok) {
    return { ok: false, step: "pane_split", error: splitRes.error };
  }

  const newPane = (splitRes.result?.pane as Record<string, unknown> | undefined) ?? splitRes.result;
  const newPaneId = (newPane?.pane_id as string | undefined) || "";
  if (!newPaneId) {
    return { ok: false, step: "pane_split", error: "herdr pane split did not return pane_id", raw: splitRes.raw };
  }

  const extraArgs = modelArgsForKind(kind, model, config.worker.modelFlag);
  const startArgs = [
    "agent",
    "start",
    opts.name,
    "--kind",
    kind,
    "--pane",
    newPaneId,
    "--timeout",
    String(opts.timeoutMs ?? 30000),
    ...(extraArgs.length > 0 ? ["--", ...extraArgs] : []),
  ];

  const startRes = await runHerdr(startArgs, (opts.timeoutMs ?? 30000) + 5000);
  if (!startRes.ok) {
    // Rollback the empty split pane so we don't leave an orphan terminal
    await runHerdr(["pane", "close", newPaneId]);
    return {
      ok: false,
      step: "agent_start",
      paneId: newPaneId,
      rolledBack: true,
      error: startRes.error,
    };
  }

  const workers = loadTrackedWorkers().filter((w) => w.name !== opts.name && w.paneId !== newPaneId);
  workers.push({
    name: opts.name,
    paneId: newPaneId,
    kind,
    model,
    cwd: resolvedCwd,
    startedAt: new Date().toISOString(),
  });
  saveTrackedWorkers(workers);

  let promptRes: Record<string, unknown> | null = null;
  if (opts.prompt) {
    const pArgs = [
      "agent",
      "prompt",
      opts.name,
      opts.prompt,
      ...(opts.wait ? ["--wait", "--timeout", String(opts.timeoutMs ?? 120000)] : []),
    ];
    const pr = await runHerdr(pArgs, opts.wait ? (opts.timeoutMs ?? 120000) + 5000 : 15000);
    promptRes = { ok: pr.ok, error: pr.error, result: pr.result };
  }

  return {
    ok: true,
    worker: {
      name: opts.name,
      paneId: newPaneId,
      kind,
      model,
      cwd: resolvedCwd,
    },
    promptResult: promptRes,
  };
}

export async function herdrStatus(opts?: {
  name?: string;
  workspaceId?: string;
}): Promise<Record<string, unknown>> {
  const [paneRes, agentRes] = await Promise.all([
    runHerdr(["pane", "list"]),
    runHerdr(["agent", "list"]),
  ]);

  if (!paneRes.ok || !agentRes.ok) {
    return {
      ok: false,
      error: paneRes.error || agentRes.error || "Failed to query herdr",
    };
  }

  const panes = ((paneRes.result?.panes as HerdrPane[]) ?? []).filter(
    (p) => !opts?.workspaceId || p.workspace_id === opts.workspaceId
  );
  const agents = ((agentRes.result?.agents as HerdrAgent[]) ?? []).filter(
    (a) => !opts?.workspaceId || a.workspace_id === opts.workspaceId
  );
  const tracked = loadTrackedWorkers();

  const paneMap = new Map(panes.map((p) => [p.pane_id, p]));
  const agentMap = new Map(agents.map((a) => [a.pane_id, a]));

  const trackedStatus = tracked
    .filter((w) => !opts?.name || w.name === opts.name)
    .map((w) => {
      const pane = paneMap.get(w.paneId);
      const agent = agentMap.get(w.paneId);
      return {
        ...w,
        alive: Boolean(pane),
        agentStatus: agent?.agent_status || pane?.agent_status || "missing",
      };
    });

  return {
    ok: true,
    trackedWorkers: trackedStatus,
    totalPanes: panes.length,
    totalAgents: agents.length,
    agents: opts?.name
      ? agents.filter((a) => a.name === opts.name)
      : agents,
  };
}

export async function herdrStop(opts: {
  name?: string;
  paneId?: string;
}): Promise<Record<string, unknown>> {
  const tracked = loadTrackedWorkers();
  let targetPaneId = opts.paneId;

  if (!targetPaneId && opts.name) {
    const match = tracked.find((w) => w.name === opts.name);
    if (match) {
      targetPaneId = match.paneId;
    } else {
      const agentRes = await runHerdr(["agent", "get", opts.name]);
      const agent = agentRes.result?.agent as HerdrAgent | undefined;
      if (agent?.pane_id) targetPaneId = agent.pane_id;
    }
  }

  if (!targetPaneId) {
    return { ok: false, error: "Could not resolve target paneId from name or paneId." };
  }

  const closeRes = await runHerdr(["pane", "close", targetPaneId]);
  const remaining = tracked.filter((w) => w.paneId !== targetPaneId && w.name !== opts.name);
  saveTrackedWorkers(remaining);

  return {
    ok: closeRes.ok,
    closedPaneId: targetPaneId,
    error: closeRes.error,
  };
}

export async function herdrCleanup(opts?: {
  dryRun?: boolean;
  force?: boolean;
  includeIdle?: boolean;
}): Promise<Record<string, unknown>> {
  const dryRun = opts?.dryRun ?? false;
  const force = opts?.force ?? false;
  const includeIdle = opts?.includeIdle ?? false;

  const [paneRes, agentRes] = await Promise.all([
    runHerdr(["pane", "list"]),
    runHerdr(["agent", "list"]),
  ]);

  if (!paneRes.ok || !agentRes.ok) {
    return { ok: false, error: paneRes.error || agentRes.error || "Failed to query herdr" };
  }

  const panes = (paneRes.result?.panes as HerdrPane[]) ?? [];
  const paneMap = new Map(panes.map((p) => [p.pane_id, p]));
  const tracked = loadTrackedWorkers();

  const staleRemoved: string[] = [];
  const candidatesToClose: Array<{ name: string; paneId: string; reason: string }> = [];
  const keptActive: Array<{ name: string; paneId: string; status: string }> = [];

  const nextTracked: TrackedWorker[] = [];

  for (const w of tracked) {
    const pane = paneMap.get(w.paneId);
    if (!pane) {
      staleRemoved.push(w.paneId);
      continue;
    }

    const status = pane.agent_status || "unknown";
    const shouldClose =
      force ||
      status === "done" ||
      status === "unknown" ||
      (includeIdle && status === "idle");

    if (shouldClose) {
      candidatesToClose.push({ name: w.name, paneId: w.paneId, reason: force ? "force" : `status=${status}` });
      if (dryRun) {
        nextTracked.push(w);
      }
    } else {
      keptActive.push({ name: w.name, paneId: w.paneId, status });
      nextTracked.push(w);
    }
  }

  const closed: Array<{ name: string; paneId: string; ok: boolean; error?: string }> = [];
  if (!dryRun) {
    for (const c of candidatesToClose) {
      const res = await runHerdr(["pane", "close", c.paneId]);
      closed.push({ name: c.name, paneId: c.paneId, ok: res.ok, error: res.error });
    }
    saveTrackedWorkers(nextTracked);
  }

  return {
    ok: true,
    dryRun,
    staleEntriesPruned: staleRemoved,
    candidates: candidatesToClose,
    closed,
    keptActive,
  };
}
