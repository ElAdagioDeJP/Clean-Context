"use strict";
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

function getTelemetryDir() {
  return (
    process.env.CLEAN_CONTEXT_TELEMETRY_DIR ||
    path.join(os.homedir(), ".clean-context", "telemetry")
  );
}

function safeKey(raw) {
  return String(raw || "default")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64) || "default";
}

function writeTelemetry(client, d) {
  try {
    if (!d || typeof d !== "object") return;
    const cw = d.context_window;
    if (!cw || typeof cw.used_percentage !== "number") return;

    const ws = d.workspace || {};
    const cwd = d.cwd || ws.current_dir || ws.project_dir || "";
    const sessionId = d.session_id || d.conversation_id || "";
    const key = sessionId
      ? safeKey(sessionId)
      : crypto.createHash("sha1").update(cwd || "global").digest("hex").slice(0, 16);

    const dir = getTelemetryDir();
    fs.mkdirSync(dir, { recursive: true });
    const outFile = path.join(dir, `${safeKey(client)}-${key}.json`);

    const payload = {
      client,
      sessionId: sessionId || undefined,
      conversationId: d.conversation_id || undefined,
      cwd: cwd || undefined,
      modelId: d.model?.id || undefined,
      modelDisplayName: d.model?.display_name || undefined,
      usedPercentage: cw.used_percentage,
      totalInputTokens: cw.total_input_tokens,
      totalOutputTokens: cw.total_output_tokens,
      contextWindowSize: cw.context_window_size,
      updatedAt: Date.now(),
    };

    fs.writeFileSync(outFile, JSON.stringify(payload, null, 2), "utf8");
  } catch {
    // Never break statusline rendering
  }
}

module.exports = { writeTelemetry };
