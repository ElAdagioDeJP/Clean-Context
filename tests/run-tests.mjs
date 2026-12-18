import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const distEntry = path.join(repoRoot, "dist", "index.js");

function parseToolJson(res) {
  assert.ok(res?.content?.[0]?.text, "Expected text content in MCP tool result");
  return JSON.parse(res.content[0].text);
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "clean-context-test-"));
  const tmpHome = path.join(tmpRoot, "cc-home");
  const tmpTelemetry = path.join(tmpHome, "telemetry");
  const tmpConfig = path.join(tmpHome, "config.json");
  fs.mkdirSync(tmpTelemetry, { recursive: true });

  console.log("0. Checking synced assets (version + rules/skill copies)...");
  const pkgVersion = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")
  ).version;
  for (const rel of [
    "server.json",
    ".claude-plugin/plugin.json",
    "plugins/clean-context/.codex-plugin/plugin.json",
  ]) {
    const v = JSON.parse(fs.readFileSync(path.join(repoRoot, rel), "utf8")).version;
    assert.equal(v, pkgVersion, `${rel} version must match package.json (${pkgVersion})`);
  }
  assert.equal(
    fs.readFileSync(path.join(repoRoot, "plugins", "clean-context", "rules", "AGENTS.md"), "utf8"),
    fs.readFileSync(path.join(repoRoot, "AGENTS.md"), "utf8"),
    "plugins rules copy must match root AGENTS.md (run: pnpm sync-assets)"
  );
  assert.equal(
    fs.readFileSync(
      path.join(repoRoot, "plugins", "clean-context", "skills", "clean-context", "SKILL.md"),
      "utf8"
    ),
    fs.readFileSync(path.join(repoRoot, "skills", "clean-context", "SKILL.md"), "utf8"),
    "plugin skill copy must match root skill (run: pnpm sync-assets)"
  );
  console.log("   OK: version + copies in sync at v" + pkgVersion);

  console.log("1. Testing shipped statusline telemetry writer -> snapshot generation...");
  // Hermetic: exercise scripts/statusline-telemetry.cjs (the exact code the
  // installer patches into statuslines) with a synthetic payload. Never touch
  // the developer's real ~/.gemini or ~/.claude statusline files.
  const sampleInput = JSON.stringify({
    session_id: "test-session-001",
    cwd: tmpRoot,
    model: { id: "gemini-4-hydrogen", display_name: "Gemini 4 Hydrogen" },
    context_window: {
      used_percentage: 28.5,
      total_input_tokens: 285000,
      context_window_size: 1000000,
    },
  });
  const telemetryRunner = path.join(tmpRoot, "run-statusline-telemetry.cjs");
  fs.writeFileSync(
    telemetryRunner,
    `const fs = require("fs");\nconst { writeTelemetry } = require(${JSON.stringify(path.join(repoRoot, "scripts", "statusline-telemetry.cjs"))});\nwriteTelemetry("antigravity", JSON.parse(fs.readFileSync(0, "utf8")));\n`
  );
  execFileSync("node", [telemetryRunner], {
    input: sampleInput,
    env: { ...process.env, CLEAN_CONTEXT_TELEMETRY_DIR: tmpTelemetry },
    encoding: "utf8",
    windowsHide: true,
  });

  const telemetryFiles = fs.readdirSync(tmpTelemetry);
  assert.ok(telemetryFiles.length > 0, "Telemetry snapshot file should exist");
  console.log("   OK:", telemetryFiles.join(", "));

  console.log("2. Connecting to MCP server over stdio...");
  const transport = new StdioClientTransport({
    command: "node",
    args: [distEntry],
    env: {
      ...process.env,
      CLEAN_CONTEXT_HOME: tmpHome,
      CLEAN_CONTEXT_CONFIG: tmpConfig,
      CLEAN_CONTEXT_TELEMETRY_DIR: tmpTelemetry,
    },
  });

  const client = new Client(
    { name: "clean-context-test-client", version: "1.0.0" },
    { capabilities: {} }
  );
  await client.connect(transport);

  const toolsList = await client.listTools();
  const toolNames = toolsList.tools.map((t) => t.name).sort();
  const expectedTools = [
    "create_handoff",
    "get_config",
    "get_context_status",
    "herdr_cleanup",
    "herdr_spawn",
    "herdr_status",
    "herdr_stop",
    "read_handoff",
    "update_config",
  ];
  assert.deepEqual(toolNames, expectedTools, "All 9 MCP tools must be registered");
  console.log("   OK: 9 tools registered");

  console.log("3. Testing get_config & update_config...");
  const cfg0 = parseToolJson(
    await client.callTool({ name: "get_config", arguments: { cwd: tmpRoot } })
  );
  assert.equal(cfg0.config.orchestrator.maxContextPercent, 50);
  assert.equal(cfg0.config.worker.maxContextPercent, 25);
  assert.equal(
    cfg0.config.worker.model,
    "opencode-go/deepseek-v4.1-flash#max"
  );

  const cfg1 = parseToolJson(
    await client.callTool({
      name: "update_config",
      arguments: {
        scope: "project",
        cwd: tmpRoot,
        orchestratorMaxContextPercent: 45,
      },
    })
  );
  assert.equal(cfg1.config.orchestrator.maxContextPercent, 45);
  console.log("   OK: config defaults & project override verified");

  console.log("4. Testing get_context_status for solo/orchestrator vs worker...");
  // Inject a 30% snapshot for tmpRoot to test 30% < 45% (ok) vs 30% >= 25% (limit_reached for worker)
  fs.writeFileSync(
    path.join(tmpTelemetry, "claude-threshold-test.json"),
    JSON.stringify({
      client: "claude",
      sessionId: "threshold-test",
      cwd: tmpRoot,
      usedPercentage: 30,
      updatedAt: Date.now() + 5000,
    })
  );

  const orchStatus = parseToolJson(
    await client.callTool({
      name: "get_context_status",
      arguments: { role: "orchestrator", sessionId: "threshold-test", cwd: tmpRoot },
    })
  );
  assert.equal(orchStatus.status, "ok");
  assert.equal(orchStatus.limitPercent, 45);

  const workerStatus = parseToolJson(
    await client.callTool({
      name: "get_context_status",
      arguments: { role: "worker", sessionId: "threshold-test", cwd: tmpRoot },
    })
  );
  assert.equal(workerStatus.status, "limit_reached");
  assert.equal(workerStatus.limitPercent, 25);
  assert.equal(workerStatus.mustSpawnWorker, false);
  assert.equal(workerStatus.requiredAction, "handoff");

  // Baja el límite del orquestador a 25 para verificar que al límite exige subagente.
  await client.callTool({
    name: "update_config",
    arguments: { scope: "project", cwd: tmpRoot, orchestratorMaxContextPercent: 25 },
  });
  const orchLimitStatus = parseToolJson(
    await client.callTool({
      name: "get_context_status",
      arguments: { role: "orchestrator", sessionId: "threshold-test", cwd: tmpRoot },
    })
  );
  assert.equal(orchLimitStatus.status, "limit_reached");
  assert.equal(orchLimitStatus.mustSpawnWorker, true);
  assert.equal(orchLimitStatus.requiredAction, "spawn_worker");
  await client.callTool({
    name: "update_config",
    arguments: { scope: "project", cwd: tmpRoot, orchestratorMaxContextPercent: 45 },
  });
  console.log("   OK: role thresholds + forced worker at limit");

  console.log("5. Testing create_handoff & read_handoff...");
  const created = parseToolJson(
    await client.callTool({
      name: "create_handoff",
      arguments: {
        cwd: tmpRoot,
        role: "orchestrator",
        contextUsedPercent: 48.2,
        summary: "Ejemplo de handoff generado durante la suite de pruebas de Clean-Context.",
        decisions: [
          "Servidor MCP stdio en Node 24 + TypeScript",
          "Telemetría unificada en ~/.clean-context/telemetry/",
        ],
        filesTouched: ["src/index.ts", "src/herdr.ts", "plugins/clean-context/plugin.json"],
        activeWorkers: [],
        nextStep: "Revisar el handoff y continuar con la siguiente tarea.",
      },
    })
  );
  assert.ok(fs.existsSync(created.filePath), "Timestamped handoff file should exist");
  assert.ok(fs.existsSync(created.latestPath), "LATEST.md should exist");

  const readBack = parseToolJson(
    await client.callTool({
      name: "read_handoff",
      arguments: { cwd: tmpRoot },
    })
  );
  assert.equal(readBack.found, true);
  assert.ok(readBack.content.includes("Clean-Context Handoff"));
  console.log("   OK: handoff written & read back:", path.basename(created.filePath));

  console.log("6. Testing live herdr_status, herdr_cleanup (dryRun), and real pane split+close...");
  const hStatus = parseToolJson(
    await client.callTool({ name: "herdr_status", arguments: {} })
  );
  if (!hStatus.ok) {
    // Hermetic environments (CI, fresh machines) may not run herdr. The live
    // pane checks are opt-in by availability, never a hard failure.
    console.log(
      `   SKIP: herdr unavailable (${hStatus.error || "unknown error"}); live pane tests skipped`
    );
  } else {
    assert.ok(hStatus.totalPanes >= 1, "At least 1 herdr pane should be running");

    const hClean = parseToolJson(
      await client.callTool({
        name: "herdr_cleanup",
        arguments: { dryRun: true },
      })
    );
    assert.equal(hClean.ok, true);

    // Real non-intrusive pane split + close test against Clean-Context pane (or first pane)
    const targetPane =
      hStatus.agents.find((a) => a.cwd && a.cwd.toLowerCase().includes("clean-context"))?.pane_id ||
      hStatus.agents[0]?.pane_id;
    if (targetPane) {
      const splitRaw = execFileSync(
        "herdr",
        ["pane", "split", "--pane", targetPane, "--direction", "right", "--cwd", repoRoot, "--no-focus"],
        { encoding: "utf8", windowsHide: true }
      );
      const splitJson = JSON.parse(splitRaw);
      const newPaneId = splitJson?.result?.pane?.pane_id;
      assert.ok(newPaneId, "herdr pane split should return new pane_id");

      const stopRes = parseToolJson(
        await client.callTool({
          name: "herdr_stop",
          arguments: { paneId: newPaneId },
        })
      );
      assert.equal(stopRes.ok, true, "herdr_stop should cleanly close the test pane");
      console.log(`   OK: live herdr pane split (${newPaneId}) & closed cleanly`);
    }
  }

  await client.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log("\nALL TESTS PASSED!");
}

main().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
