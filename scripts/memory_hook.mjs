import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureGlobalStore, loadConfig, searchMemory, syncStore } from "./memory_core.mjs";

function writeOut(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

async function readStdinJson() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => {
      try {
        resolve(data.trim() ? JSON.parse(data) : null);
      } catch {
        resolve(null);
      }
    });
    process.stdin.on("error", () => resolve(null));
  });
}

function getStateDir() {
  const dir = process.env.PLUGIN_DATA || path.join(os.tmpdir(), "antigravity-transparent-memory");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function loadJsonSafe(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    }
  } catch {
    // ignore corrupt state
  }
  return fallback;
}

function saveJsonSafe(filePath, data) {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data), "utf8");
  } catch {
    // non-fatal
  }
}

function readCompactMemoryDigest(globalMemoryDir, maxLines = 45, maxChars = 1800) {
  const memPath = path.join(globalMemoryDir, "MEMORY.md");
  if (!fs.existsSync(memPath)) return "";

  const raw = fs.readFileSync(memPath, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const lines = raw
    .split("\n")
    .filter((line) => !/^\s*<!--\s*(?:PINNED|INDEX):(?:START|END)\s*-->\s*$/.test(line));

  // Collapse multiple blank lines
  const compact = [];
  let prevBlank = false;
  for (const line of lines) {
    const isBlank = line.trim() === "";
    if (isBlank && prevBlank) continue;
    compact.push(line);
    prevBlank = isBlank;
    if (compact.length >= maxLines) break;
  }

  let text = compact.join("\n").trim();
  if (text.length > maxChars) {
    text = `${text.slice(0, maxChars - 3).replace(/\s+$/, "")}...`;
  }
  return text;
}

function formatHitLine(hit) {
  const headingPart = hit.heading ? `#${hit.heading}` : "";
  const rawSummary = (hit.summary || hit.snippet || "").replace(/\s+/g, " ").trim();
  const brief = rawSummary.length > 90 ? `${rawSummary.slice(0, 87)}...` : rawSummary;
  return `- [${hit.scope}] ${hit.path}${headingPart}: ${brief}`;
}

const LEARN_ROUTING_HINT = [
  "[transparent-memory] /learn Routing:",
  "- Run `memory_search` first to avoid duplicate entries and merge into existing notes when applicable.",
  "- Route strict always-on guardrails -> Rules, multi-step SOPs -> Skills, and debugging root causes / env pitfalls / architectural rationale / preferences -> `memory_write` (`global` or `workspace`).",
].join("\n");

function sha1Hex(text) {
  return crypto.createHash("sha1").update(String(text || ""), "utf8").digest("hex");
}

function findLatestExplicitUserStep(transcriptPath) {
  if (!transcriptPath || typeof transcriptPath !== "string") return null;
  let fd;
  try {
    if (!fs.existsSync(transcriptPath)) return null;
    const stat = fs.statSync(transcriptPath);
    if (!stat.isFile() || stat.size === 0) return null;

    fd = fs.openSync(transcriptPath, "r");
    const chunkSize = 256 * 1024;
    let pos = stat.size;
    let carry = Buffer.alloc(0);

    while (pos > 0) {
      const readStart = Math.max(0, pos - chunkSize);
      const len = pos - readStart;
      const buf = Buffer.allocUnsafe(len);
      fs.readSync(fd, buf, 0, len, readStart);

      const combined = carry.length > 0 ? Buffer.concat([buf, carry]) : buf;
      let end = combined.length;

      for (let i = combined.length - 1; i >= 0; i--) {
        if (combined[i] === 0x0a) {
          const lineBuf = combined.subarray(i + 1, end);
          end = i;
          const line = lineBuf.toString("utf8").trim();
          if (line) {
            try {
              const obj = JSON.parse(line);
              if (obj && obj.type === "USER_INPUT" && (!obj.source || obj.source === "USER_EXPLICIT")) {
                return Number.isInteger(obj.step_index) ? obj.step_index : null;
              }
            } catch {
              // skip malformed line
            }
          }
        }
      }

      carry = combined.subarray(0, end);
      pos = readStart;

      if (pos === 0 && carry.length > 0) {
        const line = carry.toString("utf8").trim();
        if (line) {
          try {
            const obj = JSON.parse(line);
            if (obj && obj.type === "USER_INPUT" && (!obj.source || obj.source === "USER_EXPLICIT")) {
              return Number.isInteger(obj.step_index) ? obj.step_index : null;
            }
          } catch {
            // ignore
          }
        }
      }
    }
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
  return null;
}

function resolveUserTurnKey(input, lastUserInput) {
  const userStepIdx = findLatestExplicitUserStep(input.transcriptPath);
  if (userStepIdx !== null) {
    return `u_step:${userStepIdx}`;
  }
  if (input.initialNumSteps !== undefined && input.initialNumSteps !== null) {
    return `init:${input.initialNumSteps}:${sha1Hex(lastUserInput)}`;
  }
  return `hash:${sha1Hex(lastUserInput)}`;
}

async function main() {
  const config = loadConfig();
  if (!config.autoRecall?.enabled) {
    writeOut({});
    return;
  }

  const input = await readStdinJson();
  if (!input || typeof input !== "object") {
    writeOut({});
    return;
  }

  const lastUserInput = typeof input.lastUserInput === "string" ? input.lastUserInput : "";
  const skipMarkers = Array.isArray(config.autoRecall?.skipInputMarkers) ? config.autoRecall.skipInputMarkers : [];
  if (skipMarkers.some((m) => typeof m === "string" && m.length > 0 && lastUserInput.includes(m))) {
    writeOut({});
    return;
  }

  const isLearnPrompt =
    config.autoRecall.learnRouting !== false && /(?:^|\s)\/learn(?:\s|$)/i.test(lastUserInput);

  const conversationId = typeof input.conversationId === "string" && input.conversationId.trim()
    ? input.conversationId.trim()
    : "default";
  const workspacePath =
    Array.isArray(input.workspacePaths) && typeof input.workspacePaths[0] === "string"
      ? input.workspacePaths[0]
      : undefined;

  const stateDir = getStateDir();
  const safeId = conversationId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const statePath = path.join(stateDir, `conv_${safeId}.json`);
  const convState = Object.assign(
    { seenFirstTurn: false, turn: 0, lastUserTurnKey: "", recentHits: [] },
    loadJsonSafe(statePath, {})
  );

  const userTurnKey = resolveUserTurnKey(input, lastUserInput);
  if (convState.seenFirstTurn && convState.lastUserTurnKey === userTurnKey) {
    writeOut({});
    return;
  }

  const nextTurn = (Number(convState.turn) || 0) + 1;
  const recentHits = Array.isArray(convState.recentHits)
    ? convState.recentHits.filter((h) => h && typeof h.key === "string" && nextTurn - Number(h.turn || 0) <= 2)
    : [];
  const recentlySurfacedKeys = new Set(recentHits.map((h) => h.key));

  const queryText = lastUserInput.trim();
  const minQueryChars = config.autoRecall.minQueryChars ?? 6;
  const topK = config.autoRecall.turnRecallTopK ?? 3;

  ensureGlobalStore(config.globalMemoryDir);
  syncStore(config.globalMemoryDir);

  if (!convState.seenFirstTurn) {
    const parts = [];
    if (config.autoRecall.injectCatalogOnFirstTurn !== false) {
      const digest = readCompactMemoryDigest(
        config.globalMemoryDir,
        config.autoRecall.maxCatalogLines ?? 45,
        1800
      );
      if (digest) {
        parts.push(`[transparent-memory] Global Memory Digest (${config.globalMemoryDir}):\n${digest}`);
      }
    }

    let firstHits = [];
    if (queryText.length >= minQueryChars) {
      const searchRes = searchMemory({
        query: queryText,
        scope: "all",
        workspacePath,
        limit: topK,
      });
      firstHits = searchRes.results || [];
      if (firstHits.length > 0) {
        parts.push(
          `[transparent-memory] Top Recall Matches:\n${firstHits.map(formatHitLine).join("\n")}`
        );
      }
    }

    if (isLearnPrompt) {
      parts.push(LEARN_ROUTING_HINT);
    }

    convState.seenFirstTurn = true;
    convState.turn = nextTurn;
    convState.lastUserTurnKey = userTurnKey;
    convState.recentHits = [
      ...recentHits,
      ...firstHits.map((h) => ({ key: `${h.scope}:${h.path}`, turn: nextTurn })),
    ];
    saveJsonSafe(statePath, convState);

    if (parts.length === 0) {
      writeOut({});
      return;
    }

    writeOut({
      injectSteps: [{ systemMessage: { systemMessage: parts.join("\n\n") } }],
      terminationBehavior: "",
    });
    return;
  }

  // Later turns: never re-inject MEMORY.md; only emit <= 6-line hint for fresh high-confidence hits or /learn routing
  let freshHits = [];
  if (queryText.length >= minQueryChars) {
    const searchRes = searchMemory({
      query: queryText,
      scope: "all",
      workspacePath,
      limit: topK + 5,
    });
    freshHits = (searchRes.results || [])
      .filter((h) => {
        const key = `${h.scope}:${h.path}`;
        if (recentlySurfacedKeys.has(key)) return false;
        if (h.path.toLowerCase() === "memory.md") return false;
        return h.matchType === "AND" || h.score >= 1.5;
      })
      .slice(0, topK);
  }

  convState.turn = nextTurn;
  convState.lastUserTurnKey = userTurnKey;
  convState.recentHits = [
    ...recentHits,
    ...freshHits.map((h) => ({ key: `${h.scope}:${h.path}`, turn: nextTurn })),
  ];
  saveJsonSafe(statePath, convState);

  if (freshHits.length === 0 && !isLearnPrompt) {
    writeOut({});
    return;
  }

  const laterParts = [];
  if (isLearnPrompt) {
    laterParts.push(LEARN_ROUTING_HINT);
  }
  if (freshHits.length > 0) {
    const hintLines = [
      "[transparent-memory] 相关记忆命中（可用 memory_read 读取完整内容）:",
      ...freshHits.slice(0, 3).map(formatHitLine),
    ].slice(0, 6);
    laterParts.push(hintLines.join("\n"));
  }

  writeOut({
    injectSteps: [{ systemMessage: { systemMessage: laterParts.join("\n\n") } }],
    terminationBehavior: "",
  });
}

main().catch(() => {
  writeOut({});
});
