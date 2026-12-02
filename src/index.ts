#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadConfig, updateConfig } from "./config.js";
import { createHandoff, readHandoff } from "./handoff.js";
import { herdrCleanup, herdrSpawn, herdrStatus, herdrStop } from "./herdr.js";
import { getContextStatus } from "./telemetry.js";

const command = process.argv[2];

if (command === "install" || command === "setup") {
  await import("../scripts/install.mjs");
  process.exit(0);
}

if (command === "help" || command === "--help" || command === "-h") {
  console.log(
    [
      "Clean-Context MCP",
      "",
      "Usage:",
      "  npx clean-context-mcp install   Configure Antigravity, Claude Code, Codex and OpenCode",
      "  npx clean-context-mcp           Run the MCP stdio server",
      "",
      "Docs: https://github.com/ElAdagioDeJP/Clean-Context",
    ].join("\n")
  );
  process.exit(0);
}

const server = new McpServer(
  {
    name: "clean-context",
    version: "1.2.0",
  },
  {
    instructions: [
      "Clean-Context controls the context budget of the session.",
      "Call get_context_status at task start, before delegating, and after large edits or tests.",
      "If status is warning: finish the current atomic step and prepare a handoff.",
      "If status is limit_reached and mustSpawnWorker is true (solo/orchestrator): you MUST call herdr_spawn with worker.model and a prompt containing the exact next step, then call create_handoff and stop starting new work. Do not skip the subagent.",
      "If you are a worker at the limit: stop, summarize, and exit cleanly.",
    ].join(" "),
  }
);

function jsonResult(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

server.tool(
  "get_context_status",
  "Reads the current agent/session context telemetry and compares used % against the configured limit for the agent's role. Returns status, requiredAction, and mustSpawnWorker; at the limit, solo/orchestrator must spawn a worker before handing off.",
  {
    role: z.enum(["orchestrator", "solo", "worker"]).optional(),
    client: z.enum(["antigravity", "claude", "codex", "opencode", "unknown"]).optional(),
    sessionId: z.string().optional(),
    cwd: z.string().optional(),
  },
  async (args) => {
    const { config } = loadConfig(args.cwd);
    const status = await getContextStatus(config, args);
    return jsonResult(status);
  }
);

server.tool(
  "get_config",
  "Returns the active Clean-Context configuration (merged global + optional project override) and config file paths.",
  {
    cwd: z.string().optional(),
  },
  async (args) => {
    const loaded = loadConfig(args.cwd);
    return jsonResult(loaded);
  }
);

server.tool(
  "update_config",
  "Updates Clean-Context configuration (maxContextPercent, models, handoffDir) globally or for the current project.",
  {
    scope: z.enum(["global", "project"]).default("global"),
    cwd: z.string().optional(),
    orchestratorMaxContextPercent: z.number().min(1).max(100).optional(),
    orchestratorModel: z.string().optional(),
    workerMaxContextPercent: z.number().min(1).max(100).optional(),
    workerKind: z.string().optional(),
    workerModel: z.string().optional(),
    workerModelFlag: z.string().optional(),
    handoffDir: z.string().optional(),
  },
  async (args) => {
    const patch: Parameters<typeof updateConfig>[0] = {};
    if (
      args.orchestratorMaxContextPercent !== undefined ||
      args.orchestratorModel !== undefined
    ) {
      patch.orchestrator = {
        ...(args.orchestratorMaxContextPercent !== undefined
          ? { maxContextPercent: args.orchestratorMaxContextPercent }
          : {}),
        ...(args.orchestratorModel !== undefined
          ? { model: args.orchestratorModel }
          : {}),
      };
    }
    if (
      args.workerMaxContextPercent !== undefined ||
      args.workerKind !== undefined ||
      args.workerModel !== undefined ||
      args.workerModelFlag !== undefined
    ) {
      patch.worker = {
        ...(args.workerMaxContextPercent !== undefined
          ? { maxContextPercent: args.workerMaxContextPercent }
          : {}),
        ...(args.workerKind !== undefined ? { kind: args.workerKind } : {}),
        ...(args.workerModel !== undefined ? { model: args.workerModel } : {}),
        ...(args.workerModelFlag !== undefined
          ? { modelFlag: args.workerModelFlag }
          : {}),
      };
    }
    if (args.handoffDir !== undefined) {
      patch.handoffDir = args.handoffDir;
    }

    const res = updateConfig(patch, args.scope, args.cwd);
    return jsonResult(res);
  }
);

server.tool(
  "herdr_spawn",
  "Spawns a worker in a split Herdr pane using the configured worker.model and worker.kind, injecting CLEAN_CONTEXT_ROLE=worker.",
  {
    name: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
    cwd: z.string().optional(),
    kind: z.string().optional(),
    model: z.string().optional(),
    direction: z.enum(["right", "down"]).optional(),
    paneId: z.string().optional(),
    prompt: z.string().optional(),
    wait: z.boolean().optional(),
    timeoutMs: z.number().int().positive().optional(),
  },
  async (args) => {
    const { config } = loadConfig(args.cwd);
    const res = await herdrSpawn(config, args);
    return jsonResult(res);
  }
);

server.tool(
  "herdr_status",
  "Lists live Herdr panes, agents, and tracked Clean-Context workers.",
  {
    name: z.string().optional(),
    workspaceId: z.string().optional(),
  },
  async (args) => {
    const res = await herdrStatus(args);
    return jsonResult(res);
  }
);

server.tool(
  "herdr_stop",
  "Cleanly stops a worker by closing its Herdr pane and removing it from tracked workers.",
  {
    name: z.string().optional(),
    paneId: z.string().optional(),
  },
  async (args) => {
    const res = await herdrStop(args);
    return jsonResult(res);
  }
);

server.tool(
  "herdr_cleanup",
  "Detects and closes orphaned, dead, or completed worker panes in Herdr, and prunes stale worker records.",
  {
    dryRun: z.boolean().optional(),
    force: z.boolean().optional(),
    includeIdle: z.boolean().optional(),
  },
  async (args) => {
    const res = await herdrCleanup(args);
    return jsonResult(res);
  }
);

server.tool(
  "create_handoff",
  "Generates a structured Markdown handoff file in handoffDir (plus LATEST.md) capturing summary, decisions, files touched, active workers, and the exact next step.",
  {
    summary: z.string(),
    decisions: z.array(z.string()).optional(),
    filesTouched: z.array(z.string()).optional(),
    nextStep: z.string(),
    role: z.enum(["orchestrator", "solo", "worker"]).optional(),
    contextUsedPercent: z.number().optional(),
    activeWorkers: z.array(z.string()).optional(),
    notes: z.string().optional(),
    cwd: z.string().optional(),
  },
  async (args) => {
    const { config } = loadConfig(args.cwd);
    const res = createHandoff(config, args, args.cwd);
    return jsonResult(res);
  }
);

server.tool(
  "read_handoff",
  "Reads the latest handoff Markdown file (or a specific handoff file) from handoffDir.",
  {
    fileName: z.string().optional(),
    cwd: z.string().optional(),
  },
  async (args) => {
    const { config } = loadConfig(args.cwd);
    const res = readHandoff(config, args.fileName, args.cwd);
    return jsonResult(res);
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("clean-context MCP fatal error:", err);
  process.exit(1);
});
