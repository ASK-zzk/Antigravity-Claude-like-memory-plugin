import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = path.resolve(__dirname, "..");

const SKIP_DIRS = new Set([".index", ".git", ".obsidian", "node_modules"]);

const SECRET_PATTERNS = [
  { name: "OpenAI-style key (sk-...)", re: /\bsk-[A-Za-z0-9]{20,}/ },
  { name: "GitHub PAT (ghp_...)", re: /\bghp_[A-Za-z0-9]{20,}/ },
  { name: "Google API key (AIza...)", re: /\bAIza[0-9A-Za-z_-]{30,}/ },
  { name: "Private key block", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

const HEX_COLOR_RE = /^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

const STARTER_GITIGNORE = [".index/", "*.sqlite*", ".DS_Store", "Thumbs.db", ""].join("\n");

const STARTER_MEMORY_MD = [
  "# Global Transparent Memory",
  "",
  "<!-- PINNED:START -->",
  "## Pinned Global Context",
  "",
  "- Add high-priority pinned notes inside this block (never overwritten by auto-indexer).",
  "<!-- PINNED:END -->",
  "",
  "<!-- INDEX:START -->",
  "_(No memory files indexed yet.)_",
  "<!-- INDEX:END -->",
  "",
].join("\n");

export function expandHome(inputPath) {
  if (typeof inputPath !== "string") return "";
  const trimmed = inputPath.trim();
  if (!trimmed) return "";
  if (trimmed === "~") {
    return os.homedir();
  }
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    const rest = trimmed.slice(2);
    const segments = rest.split(/[\\/]+/).filter(Boolean);
    return segments.length > 0 ? path.join(os.homedir(), ...segments) : os.homedir();
  }
  return trimmed;
}

export const DEFAULT_CONFIG = {
  globalMemoryDir: path.join(os.homedir(), ".gemini", "memory"),
  enableWorkspaceMemory: true,
  autoRecall: {
    enabled: true,
    injectCatalogOnFirstTurn: true,
    maxCatalogLines: 45,
    turnRecallTopK: 3,
    minQueryChars: 6,
    learnRouting: true,
    skipInputMarkers: ["[CONTEXT_AUTOSPLIT_CHILD]"],
  },
};

export function loadConfig() {
  const configPath = process.env.TRANSPARENT_MEMORY_CONFIG_PATH || path.join(PLUGIN_ROOT, "config.json");
  let raw = {};
  try {
    if (fs.existsSync(configPath)) {
      raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
    }
  } catch {
    raw = {};
  }

  const rawEnvDir =
    typeof process.env.TRANSPARENT_MEMORY_DIR === "string" ? process.env.TRANSPARENT_MEMORY_DIR.trim() : "";
  const rawConfigDir = typeof raw.globalMemoryDir === "string" ? raw.globalMemoryDir.trim() : "";
  const rawDir = rawEnvDir || rawConfigDir || DEFAULT_CONFIG.globalMemoryDir;
  const globalMemoryDir = path.resolve(expandHome(rawDir));

  const enableWorkspaceMemory =
    raw.enableWorkspaceMemory !== undefined ? Boolean(raw.enableWorkspaceMemory) : DEFAULT_CONFIG.enableWorkspaceMemory;

  const rawAuto = raw.autoRecall && typeof raw.autoRecall === "object" ? raw.autoRecall : {};
  const autoRecall = {
    enabled: rawAuto.enabled !== undefined ? Boolean(rawAuto.enabled) : DEFAULT_CONFIG.autoRecall.enabled,
    injectCatalogOnFirstTurn:
      rawAuto.injectCatalogOnFirstTurn !== undefined
        ? Boolean(rawAuto.injectCatalogOnFirstTurn)
        : DEFAULT_CONFIG.autoRecall.injectCatalogOnFirstTurn,
    maxCatalogLines: Number.isFinite(Number(rawAuto.maxCatalogLines))
      ? Math.max(5, Number(rawAuto.maxCatalogLines))
      : DEFAULT_CONFIG.autoRecall.maxCatalogLines,
    turnRecallTopK: Number.isFinite(Number(rawAuto.turnRecallTopK))
      ? Math.max(1, Number(rawAuto.turnRecallTopK))
      : DEFAULT_CONFIG.autoRecall.turnRecallTopK,
    minQueryChars: Number.isFinite(Number(rawAuto.minQueryChars))
      ? Math.max(1, Number(rawAuto.minQueryChars))
      : DEFAULT_CONFIG.autoRecall.minQueryChars,
    learnRouting:
      rawAuto.learnRouting !== undefined ? Boolean(rawAuto.learnRouting) : DEFAULT_CONFIG.autoRecall.learnRouting,
    skipInputMarkers: Array.isArray(rawAuto.skipInputMarkers)
      ? Array.from(
          new Set(rawAuto.skipInputMarkers.filter((m) => typeof m === "string" && m.length > 0))
        )
      : [...DEFAULT_CONFIG.autoRecall.skipInputMarkers],
  };

  return {
    globalMemoryDir,
    enableWorkspaceMemory,
    autoRecall,
  };
}

export function ensureGlobalStore(storeDir) {
  if (!storeDir || typeof storeDir !== "string") {
    return { dir: "", createdDir: false, createdGitignore: false, createdMemoryMd: false };
  }
  const resolved = path.resolve(expandHome(storeDir));
  let createdDir = false;
  if (!fs.existsSync(resolved)) {
    fs.mkdirSync(resolved, { recursive: true });
    createdDir = true;
  }

  let createdGitignore = false;
  const gitignorePath = path.join(resolved, ".gitignore");
  if (!fs.existsSync(gitignorePath)) {
    atomicWriteUtf8(gitignorePath, STARTER_GITIGNORE);
    createdGitignore = true;
  }

  let createdMemoryMd = false;
  const memoryMdPath = path.join(resolved, "MEMORY.md");
  if (!fs.existsSync(memoryMdPath)) {
    atomicWriteUtf8(memoryMdPath, STARTER_MEMORY_MD);
    createdMemoryMd = true;
  }

  return { dir: resolved, createdDir, createdGitignore, createdMemoryMd };
}

export function getWorkspaceMemoryDir(workspacePath) {
  if (!workspacePath || typeof workspacePath !== "string" || !workspacePath.trim()) {
    return null;
  }
  return path.join(path.resolve(workspacePath.trim()), ".agents", "memory");
}

export function resolveStores({ scope = "all", workspacePath, config = loadConfig() } = {}) {
  const stores = [];
  if (scope === "all" || scope === "global") {
    stores.push({ scope: "global", dir: config.globalMemoryDir, exists: fs.existsSync(config.globalMemoryDir) });
  }
  if ((scope === "all" || scope === "workspace") && config.enableWorkspaceMemory) {
    const wsDir = getWorkspaceMemoryDir(workspacePath);
    if (wsDir) {
      stores.push({ scope: "workspace", dir: wsDir, exists: fs.existsSync(wsDir) });
    }
  }
  return stores;
}

export function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

export function normalizeRelPath(p) {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

export function toSlug(relPath) {
  return normalizeRelPath(relPath).replace(/\.md$/i, "").toLowerCase();
}

export function normalizeWikilinkTarget(raw) {
  const target = String(raw || "")
    .split("|")[0]
    .split("#")[0]
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .replace(/\.md$/i, "")
    .toLowerCase();
  return target;
}

export function resolveSafeStorePath(storeDir, targetPath) {
  if (typeof targetPath !== "string" || !targetPath.trim()) {
    throw new Error("Invalid memory path: path must be a non-empty string.");
  }
  const trimmed = targetPath.trim();
  if (trimmed.includes("\0")) {
    throw new Error("Invalid memory path: null byte not allowed.");
  }
  if (path.isAbsolute(trimmed) || /^[A-Za-z]:/.test(trimmed) || trimmed.startsWith("/") || trimmed.startsWith("\\")) {
    throw new Error(`Invalid memory path "${targetPath}": absolute paths are not allowed.`);
  }

  const normalized = trimmed.replace(/\\/g, "/");
  const segments = normalized.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      throw new Error(`Invalid memory path "${targetPath}": path traversal or empty segment is not allowed.`);
    }
  }

  const withExt = normalized.toLowerCase().endsWith(".md") ? normalized : `${normalized}.md`;
  const resolvedRoot = path.resolve(storeDir);
  const absPath = path.resolve(resolvedRoot, withExt);
  const relCheck = path.relative(resolvedRoot, absPath);
  if (!relCheck || relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
    throw new Error(`Invalid memory path "${targetPath}": escapes store directory.`);
  }

  return {
    relPath: normalizeRelPath(relCheck),
    absPath,
  };
}

export function assertNoSecrets(...texts) {
  for (const text of texts) {
    if (typeof text !== "string" || !text) continue;
    for (const pat of SECRET_PATTERNS) {
      if (pat.re.test(text)) {
        throw new Error(`Refusing to write memory: detected potential secret (${pat.name}).`);
      }
    }
  }
}

function unquoteYamlScalar(val) {
  const s = val.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    if (s.startsWith('"')) {
      try {
        return JSON.parse(s);
      } catch {
        return s.slice(1, -1);
      }
    }
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

function parseTagList(raw) {
  if (Array.isArray(raw)) {
    return raw.map((t) => String(t).trim().toLowerCase()).filter(Boolean);
  }
  const s = String(raw || "").trim();
  if (!s) return [];
  const inner = s.startsWith("[") && s.endsWith("]") ? s.slice(1, -1) : s;
  return inner
    .split(",")
    .map((t) => unquoteYamlScalar(t).trim().replace(/^#/, "").toLowerCase())
    .filter(Boolean);
}

function stripCodeBlocksAndInline(text) {
  // Preserve newlines when blanking fenced code blocks and inline code
  let out = text.replace(/(^|\n)(```|~~~)[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g, (m) =>
    m.replace(/[^\n]/g, " ")
  );
  out = out.replace(/`[^`\n]+`/g, (m) => " ".repeat(m.length));
  return out;
}

export function extractInlineTags(body) {
  const cleaned = stripCodeBlocksAndInline(body);
  const tags = new Set();
  const re = /(?:^|[\s,(;])#([A-Za-z0-9_\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff/-]*)/gm;
  let match;
  while ((match = re.exec(cleaned)) !== null) {
    const tag = match[1];
    if (/^\d+$/.test(tag)) continue;
    if (HEX_COLOR_RE.test(tag)) continue;
    tags.add(tag.toLowerCase());
  }
  return Array.from(tags);
}

export function extractWikilinks(body) {
  const cleaned = stripCodeBlocksAndInline(body);
  const targets = new Set();
  const re = /\[\[([^\]\n]+)\]\]/g;
  let match;
  while ((match = re.exec(cleaned)) !== null) {
    const slug = normalizeWikilinkTarget(match[1]);
    if (slug) {
      targets.add(slug);
    }
  }
  return Array.from(targets);
}

export function maskMemoryIndexBlock(body) {
  return body.replace(
    /(<!--\s*INDEX:START\s*-->)([\s\S]*?)(<!--\s*INDEX:END\s*-->)/g,
    (_, start, middle, end) => `${start}${middle.replace(/[^\n]/g, "")}${end}`
  );
}

export function parseMarkdown(rawText, relPath = "") {
  const normalized = String(rawText || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");

  const meta = {
    title: "",
    summary: "",
    tags: [],
    updated: "",
  };

  let bodyStartLine = 0;
  if (lines[0] === "---") {
    let endIdx = -1;
    for (let i = 1; i < lines.length; i++) {
      if (lines[i] === "---" || lines[i] === "...") {
        endIdx = i;
        break;
      }
    }
    if (endIdx !== -1) {
      const fmLines = lines.slice(1, endIdx);
      bodyStartLine = endIdx + 1;
      let currentArrayKey = null;
      for (const line of fmLines) {
        const listMatch = /^\s*-\s+(.+?)\s*$/.exec(line);
        if (listMatch && currentArrayKey === "tags") {
          meta.tags.push(...parseTagList(listMatch[1]));
          continue;
        }
        const kvMatch = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
        if (kvMatch) {
          const key = kvMatch[1].toLowerCase();
          const val = kvMatch[2].trim();
          currentArrayKey = null;
          if (key === "title") {
            meta.title = unquoteYamlScalar(val);
          } else if (key === "summary") {
            meta.summary = unquoteYamlScalar(val);
          } else if (key === "updated") {
            meta.updated = unquoteYamlScalar(val);
          } else if (key === "tags") {
            if (!val) {
              currentArrayKey = "tags";
            } else {
              meta.tags.push(...parseTagList(val));
            }
          }
        } else {
          currentArrayKey = null;
        }
      }
    }
  }

  const body = lines.slice(bodyStartLine).join("\n");
  const indexMaskedBody =
    normalizeRelPath(relPath).toLowerCase() === "memory.md" ? maskMemoryIndexBlock(body) : body;

  const inlineTags = extractInlineTags(indexMaskedBody);
  const mergedTags = Array.from(new Set([...meta.tags, ...inlineTags]));
  meta.tags = mergedTags;

  if (!meta.title) {
    const h1Match = /^#\s+(.+?)\s*$/m.exec(indexMaskedBody);
    if (h1Match) {
      meta.title = h1Match[1].trim();
    } else if (relPath) {
      meta.title = path.basename(relPath, ".md");
    }
  }

  const outlinks = extractWikilinks(indexMaskedBody);
  const chunks = chunkMarkdownBody(indexMaskedBody, meta.title || path.basename(relPath || "note", ".md"), bodyStartLine);

  return {
    meta,
    body,
    bodyStartLine,
    outlinks,
    chunks,
  };
}

export function chunkMarkdownBody(body, fallbackTitle, lineOffset = 0) {
  const lines = body.split("\n");
  const chunks = [];
  let inFence = false;
  let fenceMarker = "";

  let currentHeading = fallbackTitle || "";
  let currentStart = lineOffset + 1;
  let buffer = [];

  const flush = (endLine1Based) => {
    const text = buffer.join("\n").trim();
    if (!text && chunks.length > 0) return;
    if (!text && chunks.length === 0 && !currentHeading) return;
    chunks.push({
      section_idx: chunks.length,
      heading: currentHeading,
      content: text,
      line_start: currentStart,
      line_end: Math.max(currentStart, endLine1Based),
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = lineOffset + i + 1;

    const fenceMatch = /^\s*(```|~~~)/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (marker === fenceMarker) {
        inFence = false;
        fenceMarker = "";
      }
      buffer.push(line);
      continue;
    }

    if (!inFence) {
      const hMatch = /^(#{1,3})\s+(.+?)\s*$/.exec(line);
      if (hMatch) {
        if (buffer.some((l) => l.trim().length > 0)) {
          flush(lineNum - 1);
        }
        currentHeading = hMatch[2].trim();
        currentStart = lineNum;
        buffer = [line];
        continue;
      }
    }

    buffer.push(line);
  }

  flush(lineOffset + lines.length);

  if (chunks.length === 0) {
    chunks.push({
      section_idx: 0,
      heading: fallbackTitle || "",
      content: body.trim(),
      line_start: lineOffset + 1,
      line_end: Math.max(lineOffset + 1, lineOffset + lines.length),
    });
  }

  return chunks;
}

export function buildSearchTokens(text) {
  if (!text || typeof text !== "string") return "";
  const tokens = [];

  // 1. CJK runs: emit unigrams AND overlapping 2-char bigrams
  const cjkRe = /[\u4e00-\u9fff]+/g;
  let m;
  while ((m = cjkRe.exec(text)) !== null) {
    const run = m[0];
    for (let i = 0; i < run.length; i++) {
      tokens.push(run[i]);
    }
    for (let i = 0; i < run.length - 1; i++) {
      tokens.push(run.slice(i, i + 2));
    }
  }

  // 2. Non-CJK word/identifier runs: split kebab/snake/dot/slash and camelCase
  const wordRe = /[A-Za-z0-9_.-]+/g;
  while ((m = wordRe.exec(text)) !== null) {
    const raw = m[0];
    const cleanWhole = raw.replace(/^[._-]+|[._-]+$/g, "");
    if (!cleanWhole) continue;

    // Split on separators (-, _, .)
    const parts = cleanWhole.split(/[-_.]+/).filter(Boolean);
    for (const part of parts) {
      const lowerPart = part.toLowerCase();
      tokens.push(lowerPart);

      // Split camelCase / PascalCase boundaries
      const camelSplit = part
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
        .split(/\s+/)
        .map((s) => s.toLowerCase())
        .filter(Boolean);

      if (camelSplit.length > 1) {
        for (const sub of camelSplit) {
          tokens.push(sub);
        }
      }
    }

    // If compound identifier had no separators other than camelCase, also preserve full joined token
    const joined = parts.join("").toLowerCase();
    if (parts.length > 1 && joined) {
      tokens.push(joined);
    }
  }

  return tokens.join(" ");
}

function serializeFrontmatter(meta) {
  const formatScalar = (val) => {
    const s = String(val ?? "");
    if (/[:#"'\[\]{},&*?|>!%@`]|^\s|\s$/.test(s)) {
      return JSON.stringify(s);
    }
    return s;
  };

  const lines = ["---"];
  if (meta.title) lines.push(`title: ${formatScalar(meta.title)}`);
  if (meta.summary) lines.push(`summary: ${formatScalar(meta.summary)}`);
  const tags = Array.isArray(meta.tags) ? meta.tags : [];
  lines.push(`tags: [${tags.map((t) => formatScalar(t)).join(", ")}]`);
  lines.push(`updated: ${meta.updated || todayIsoDate()}`);
  lines.push("---");
  return lines.join("\n");
}

function atomicWriteUtf8(absPath, content) {
  const dir = path.dirname(absPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
  fs.writeFileSync(tmpPath, content, "utf8");
  fs.renameSync(tmpPath, absPath);
}

function withBusyRetry(fn, retries = 5) {
  let attempt = 0;
  while (true) {
    try {
      return fn();
    } catch (err) {
      const msg = String(err?.message || "");
      if (attempt < retries && (msg.includes("SQLITE_BUSY") || msg.includes("database is locked"))) {
        attempt++;
        const waitUntil = Date.now() + 25 * attempt;
        while (Date.now() < waitUntil) {
          // short spin backoff for transient WAL init contention
        }
        continue;
      }
      throw err;
    }
  }
}

export function openStoreDb(storeDir) {
  const indexDir = path.join(storeDir, ".index");
  fs.mkdirSync(indexDir, { recursive: true });
  const dbPath = path.join(indexDir, "memory.sqlite");

  return withBusyRetry(() => {
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA busy_timeout = 5000;");
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");

    db.exec(`
      CREATE TABLE IF NOT EXISTS files (
        path TEXT PRIMARY KEY,
        title TEXT,
        summary TEXT,
        tags_json TEXT,
        mtime_ms INTEGER,
        size INTEGER,
        sha256 TEXT,
        updated_at TEXT
      );
      CREATE TABLE IF NOT EXISTS chunks (
        id INTEGER PRIMARY KEY,
        path TEXT,
        section_idx INTEGER,
        heading TEXT,
        content TEXT,
        line_start INTEGER,
        line_end INTEGER
      );
      CREATE TABLE IF NOT EXISTS links (
        src_path TEXT,
        target_slug TEXT,
        PRIMARY KEY(src_path, target_slug)
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
        path,
        title,
        heading,
        tags_text,
        search_tokens,
        tokenize = 'unicode61'
      );
    `);

    return db;
  });
}

function walkMarkdownFiles(storeDir) {
  const results = [];
  if (!fs.existsSync(storeDir)) return results;

  const stack = [storeDir];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".tmp-")) continue;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        stack.push(path.join(current, entry.name));
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        const absPath = path.join(current, entry.name);
        const relPath = normalizeRelPath(path.relative(storeDir, absPath));
        const stat = fs.statSync(absPath);
        results.push({
          relPath,
          absPath,
          size: stat.size,
          mtimeMs: Math.floor(stat.mtimeMs),
        });
      }
    }
  }

  results.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return results;
}

function formatCatalogEntries(fileRows) {
  const nonIndex = fileRows
    .filter((f) => f.path.toLowerCase() !== "memory.md")
    .sort((a, b) => toSlug(a.path).localeCompare(toSlug(b.path)));

  if (nonIndex.length === 0) {
    return "_(No memory files indexed yet.)_";
  }

  return nonIndex
    .map((f) => {
      const slug = toSlug(f.path);
      const title = f.title || path.basename(f.path, ".md");
      const summaryPart = f.summary ? ` · ${f.summary}` : "";
      let tags = [];
      try {
        tags = JSON.parse(f.tags_json || "[]");
      } catch {
        tags = [];
      }
      const metaParts = [...tags];
      if (f.updated_at) metaParts.push(f.updated_at);
      const metaStr = metaParts.length > 0 ? ` *(${metaParts.join(", ")})*` : "";
      return `- [[${slug}]] — **${title}**${summaryPart}${metaStr}`;
    })
    .join("\n");
}

function updateMemoryMdIndex(storeDir, allFileRows) {
  const memoryMdPath = path.join(storeDir, "MEMORY.md");
  const indexBody = formatCatalogEntries(allFileRows);
  const newBlock = `<!-- INDEX:START -->\n${indexBody}\n<!-- INDEX:END -->`;

  let currentContent = "";
  let existed = false;
  if (fs.existsSync(memoryMdPath)) {
    existed = true;
    currentContent = fs.readFileSync(memoryMdPath, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  } else {
    currentContent = [
      "# Global Transparent Memory",
      "",
      "<!-- PINNED:START -->",
      "## Pinned Global Context",
      "",
      "- Add high-priority pinned notes inside this block.",
      "<!-- PINNED:END -->",
      "",
      newBlock,
      "",
    ].join("\n");
  }

  let updatedContent;
  if (!existed) {
    updatedContent = currentContent;
  } else if (/<!--\s*INDEX:START\s*-->[\s\S]*?<!--\s*INDEX:END\s*-->/.test(currentContent)) {
    updatedContent = currentContent.replace(
      /<!--\s*INDEX:START\s*-->[\s\S]*?<!--\s*INDEX:END\s*-->/,
      () => newBlock
    );
  } else {
    updatedContent = `${currentContent.replace(/\s+$/, "")}\n\n${newBlock}\n`;
  }

  if (!existed || updatedContent !== currentContent) {
    atomicWriteUtf8(memoryMdPath, updatedContent);
    return true;
  }
  return false;
}

function indexSingleFileIntoDb(db, storeDir, fileInfo) {
  const rawText = fs.readFileSync(fileInfo.absPath, "utf8");
  const sha256 = crypto.createHash("sha256").update(rawText).digest("hex");
  const parsed = parseMarkdown(rawText, fileInfo.relPath);
  const tagsJson = JSON.stringify(parsed.meta.tags);
  const tagsText = parsed.meta.tags.join(" ");
  const updatedAt = parsed.meta.updated || "";

  // Remove old chunks/fts/links for this path
  const oldChunkIds = db.prepare("SELECT id FROM chunks WHERE path = ?").all(fileInfo.relPath);
  const delFts = db.prepare("DELETE FROM chunks_fts WHERE rowid = ?");
  for (const row of oldChunkIds) {
    delFts.run(row.id);
  }
  db.prepare("DELETE FROM chunks WHERE path = ?").run(fileInfo.relPath);
  db.prepare("DELETE FROM links WHERE src_path = ?").run(fileInfo.relPath);

  db.prepare(
    `INSERT OR REPLACE INTO files (path, title, summary, tags_json, mtime_ms, size, sha256, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    fileInfo.relPath,
    parsed.meta.title,
    parsed.meta.summary,
    tagsJson,
    fileInfo.mtimeMs,
    fileInfo.size,
    sha256,
    updatedAt
  );

  const insertChunk = db.prepare(
    `INSERT INTO chunks (path, section_idx, heading, content, line_start, line_end)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  const insertFts = db.prepare(
    `INSERT INTO chunks_fts (rowid, path, title, heading, tags_text, search_tokens)
     VALUES (?, ?, ?, ?, ?, ?)`
  );

  for (const chunk of parsed.chunks) {
    const res = insertChunk.run(
      fileInfo.relPath,
      chunk.section_idx,
      chunk.heading,
      chunk.content,
      chunk.line_start,
      chunk.line_end
    );
    const rowId = Number(res.lastInsertRowid);
    const tokenSource = [
      fileInfo.relPath,
      parsed.meta.title,
      parsed.meta.summary,
      chunk.heading,
      tagsText,
      chunk.content,
    ]
      .filter(Boolean)
      .join("\n");
    const searchTokens = buildSearchTokens(tokenSource);

    insertFts.run(
      rowId,
      fileInfo.relPath,
      parsed.meta.title,
      chunk.heading,
      tagsText,
      searchTokens
    );
  }

  const insertLink = db.prepare("INSERT OR IGNORE INTO links (src_path, target_slug) VALUES (?, ?)");
  for (const slug of parsed.outlinks) {
    insertLink.run(fileInfo.relPath, slug);
  }

  return {
    path: fileInfo.relPath,
    title: parsed.meta.title,
    summary: parsed.meta.summary,
    tags_json: tagsJson,
    updated_at: updatedAt,
  };
}

export function syncStore(storeDir, { reindex = false, createIfMissing = false, isGlobal } = {}) {
  const resolvedStoreDir = path.resolve(expandHome(storeDir));
  const config = loadConfig();
  const isGlobalStore = isGlobal !== undefined ? Boolean(isGlobal) : resolvedStoreDir === config.globalMemoryDir;
  if (isGlobalStore) {
    ensureGlobalStore(resolvedStoreDir);
  } else if (!fs.existsSync(resolvedStoreDir)) {
    if (!createIfMissing) {
      return { synced: false, added: 0, updated: 0, removed: 0, indexRegenerated: false };
    }
    fs.mkdirSync(resolvedStoreDir, { recursive: true });
  }
  storeDir = resolvedStoreDir;

  const db = openStoreDb(storeDir);
  try {
    if (reindex) {
      withBusyRetry(() => {
        db.exec("BEGIN IMMEDIATE;");
        try {
          db.exec("DELETE FROM chunks_fts; DELETE FROM chunks; DELETE FROM links; DELETE FROM files;");
          db.exec("COMMIT;");
        } catch (err) {
          db.exec("ROLLBACK;");
          throw err;
        }
      });
    }

    const diskFiles = walkMarkdownFiles(storeDir);
    const diskMap = new Map(diskFiles.map((f) => [f.relPath, f]));

    const dbRows = db
      .prepare("SELECT path, title, summary, tags_json, mtime_ms, size, sha256, updated_at FROM files")
      .all();
    const dbMap = new Map(dbRows.map((r) => [r.path, r]));

    const removedPaths = [];
    for (const row of dbRows) {
      if (!diskMap.has(row.path)) {
        removedPaths.push(row.path);
      }
    }

    const changedFiles = [];
    for (const f of diskFiles) {
      const prev = dbMap.get(f.relPath);
      if (!prev || prev.size !== f.size || prev.mtime_ms !== f.mtimeMs) {
        changedFiles.push(f);
      }
    }

    let catalogMetadataChanged = reindex;
    for (const rp of removedPaths) {
      if (rp.toLowerCase() !== "memory.md") {
        catalogMetadataChanged = true;
      }
    }

    if (changedFiles.length === 0 && removedPaths.length === 0 && !reindex) {
      return { synced: true, added: 0, updated: 0, removed: 0, indexRegenerated: false };
    }

    let addedCount = 0;
    let updatedCount = 0;

    withBusyRetry(() => {
      db.exec("BEGIN IMMEDIATE;");
      try {
        const delFts = db.prepare("DELETE FROM chunks_fts WHERE rowid = ?");
        const getChunkIds = db.prepare("SELECT id FROM chunks WHERE path = ?");
        const delChunks = db.prepare("DELETE FROM chunks WHERE path = ?");
        const delLinks = db.prepare("DELETE FROM links WHERE src_path = ?");
        const delFiles = db.prepare("DELETE FROM files WHERE path = ?");

        for (const rp of removedPaths) {
          for (const row of getChunkIds.all(rp)) {
            delFts.run(row.id);
          }
          delChunks.run(rp);
          delLinks.run(rp);
          delFiles.run(rp);
        }

        for (const f of changedFiles) {
          const prev = dbMap.get(f.relPath);
          if (prev) updatedCount++;
          else addedCount++;

          const indexed = indexSingleFileIntoDb(db, storeDir, f);
          if (f.relPath.toLowerCase() !== "memory.md") {
            if (
              !prev ||
              prev.title !== indexed.title ||
              prev.summary !== indexed.summary ||
              prev.tags_json !== indexed.tags_json ||
              prev.updated_at !== indexed.updated_at
            ) {
              catalogMetadataChanged = true;
            }
          }
        }

        db.exec("COMMIT;");
      } catch (err) {
        db.exec("ROLLBACK;");
        throw err;
      }
    });

    let indexRegenerated = false;
    if (catalogMetadataChanged || (!diskMap.has("MEMORY.md") && diskFiles.length > 0)) {
      const allRows = db
        .prepare("SELECT path, title, summary, tags_json, updated_at FROM files ORDER BY path ASC")
        .all();
      const wroteMemoryMd = updateMemoryMdIndex(storeDir, allRows);
      if (wroteMemoryMd) {
        indexRegenerated = true;
        const memAbs = path.join(storeDir, "MEMORY.md");
        const stat = fs.statSync(memAbs);
        withBusyRetry(() => {
          db.exec("BEGIN IMMEDIATE;");
          try {
            indexSingleFileIntoDb(db, storeDir, {
              relPath: "MEMORY.md",
              absPath: memAbs,
              size: stat.size,
              mtimeMs: Math.floor(stat.mtimeMs),
            });
            db.exec("COMMIT;");
          } catch (err) {
            db.exec("ROLLBACK;");
            throw err;
          }
        });
      }
    }

    return {
      synced: true,
      added: addedCount,
      updated: updatedCount,
      removed: removedPaths.length,
      indexRegenerated,
    };
  } finally {
    db.close();
  }
}

function buildSafeFtsTerms(query) {
  const rawTokens = buildSearchTokens(query).split(/\s+/).filter(Boolean);
  const unique = [];
  const seen = new Set();
  for (const t of rawTokens) {
    const cleaned = t.replace(/"/g, "");
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    unique.push(cleaned);
    if (unique.length >= 24) break;
  }
  return unique.map((t) => `"${t}"`);
}

function getFileRelatedLinks(db, relPath) {
  const slug = toSlug(relPath);
  const outlinks = db
    .prepare("SELECT target_slug FROM links WHERE src_path = ? ORDER BY target_slug ASC")
    .all(relPath)
    .map((r) => r.target_slug);

  const backlinks = db
    .prepare("SELECT src_path FROM links WHERE target_slug = ? AND src_path != ? ORDER BY src_path ASC")
    .all(slug, relPath)
    .map((r) => r.src_path);

  return { outlinks, backlinks };
}

function searchSingleStore({ storeDir, scope, query, requestedTags, limit }) {
  if (!fs.existsSync(storeDir)) return [];
  syncStore(storeDir);

  const db = openStoreDb(storeDir);
  try {
    const qTrim = String(query || "").trim();
    const qLower = qTrim.toLowerCase();

    if (!qTrim && requestedTags.length === 0) {
      return [];
    }

    const candidates = new Map();

    if (!qTrim && requestedTags.length > 0) {
      const rows = db
        .prepare(
          `SELECT c.id, c.path, c.section_idx, c.heading, c.content, c.line_start, c.line_end,
                  f.title, f.summary, f.tags_json, f.updated_at
           FROM chunks c
           JOIN files f ON f.path = c.path
           WHERE c.section_idx = 0
           ORDER BY f.updated_at DESC, c.path ASC`
        )
        .all();
      for (const r of rows) {
        candidates.set(r.id, { ...r, score: 1.0, matchType: "TAG" });
      }
    } else {
      const ftsTerms = buildSafeFtsTerms(qTrim);
      if (ftsTerms.length === 0) return [];

      const runMatchQuery = (expr, bonus, matchType) => {
        const sql = `
          SELECT c.id, c.path, c.section_idx, c.heading, c.content, c.line_start, c.line_end,
                 f.title, f.summary, f.tags_json, f.updated_at,
                 (-bm25(chunks_fts, 1.0, 4.0, 3.0, 3.5, 1.0)) AS raw_bm25
          FROM chunks_fts
          JOIN chunks c ON c.id = chunks_fts.rowid
          JOIN files f ON f.path = c.path
          WHERE chunks_fts MATCH ?
          ORDER BY raw_bm25 DESC
          LIMIT ?
        `;
        const rows = db.prepare(sql).all(expr, Math.max(limit * 4, 24));
        for (const r of rows) {
          const hay = `${r.path}\n${r.title}\n${r.heading}\n${r.content}`.toLowerCase();
          const exactBonus = qLower.length >= 2 && hay.includes(qLower) ? 8.0 : 0;
          const totalScore = Number(r.raw_bm25 || 0) + bonus + exactBonus;
          const prev = candidates.get(r.id);
          if (!prev || totalScore > prev.score) {
            candidates.set(r.id, {
              ...r,
              score: totalScore,
              matchType: prev?.matchType === "AND" ? "AND" : matchType,
            });
          }
        }
      };

      if (ftsTerms.length > 1) {
        runMatchQuery(ftsTerms.join(" AND "), 5.0, "AND");
      } else {
        runMatchQuery(ftsTerms[0], 5.0, "AND");
      }

      if (ftsTerms.length > 1) {
        runMatchQuery(ftsTerms.join(" OR "), 0, "OR");
      }
    }

    const filtered = [];
    for (const item of candidates.values()) {
      let fileTags = [];
      try {
        fileTags = JSON.parse(item.tags_json || "[]");
      } catch {
        fileTags = [];
      }
      if (requestedTags.length > 0) {
        const tagSet = new Set(fileTags.map((t) => t.toLowerCase()));
        const hasAll = requestedTags.every((t) => tagSet.has(t));
        if (!hasAll) continue;
      }

      const related = getFileRelatedLinks(db, item.path);
      const snippet =
        item.content.length > 360 ? `${item.content.slice(0, 360).replace(/\s+$/, "")}...` : item.content;

      filtered.push({
        scope,
        path: item.path,
        title: item.title || path.basename(item.path, ".md"),
        summary: item.summary || "",
        tags: fileTags,
        updated: item.updated_at || "",
        sectionIdx: item.section_idx,
        heading: item.heading || "",
        lineStart: item.line_start,
        lineEnd: item.line_end,
        snippet,
        score: Number(item.score.toFixed(4)),
        matchType: item.matchType,
        related,
      });
    }

    filtered.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
    return filtered.slice(0, limit);
  } finally {
    db.close();
  }
}

export function searchMemory({ query = "", scope = "all", workspacePath, tags, limit = 8 } = {}) {
  const config = loadConfig();
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 8));
  const requestedTags = parseTagList(tags);

  const stores = resolveStores({ scope, workspacePath, config });
  const allHits = [];
  for (const s of stores) {
    if (s.scope === "global") {
      ensureGlobalStore(s.dir);
      s.exists = fs.existsSync(s.dir);
    }
    if (!s.exists) continue;
    allHits.push(
      ...searchSingleStore({
        storeDir: s.dir,
        scope: s.scope,
        query,
        requestedTags,
        limit: safeLimit,
      })
    );
  }

  allHits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return {
    query,
    scope,
    total: Math.min(allHits.length, safeLimit),
    results: allHits.slice(0, safeLimit),
  };
}

export function readMemory({ targetPath, scope = "global", workspacePath } = {}) {
  const config = loadConfig();
  const stores = resolveStores({ scope, workspacePath, config });
  const targetStore = stores.find((s) => s.scope === scope) || stores[0];
  if (!targetStore) {
    throw new Error(`No store available for scope "${scope}".`);
  }

  if (targetStore.scope === "global") {
    ensureGlobalStore(targetStore.dir);
  }

  const { relPath, absPath } = resolveSafeStorePath(targetStore.dir, targetPath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Memory file not found: ${relPath} (scope=${targetStore.scope})`);
  }

  syncStore(targetStore.dir);
  const content = fs.readFileSync(absPath, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const parsed = parseMarkdown(content, relPath);

  const db = openStoreDb(targetStore.dir);
  let related = { outlinks: parsed.outlinks, backlinks: [] };
  try {
    related = getFileRelatedLinks(db, relPath);
  } finally {
    db.close();
  }

  return {
    scope: targetStore.scope,
    path: relPath,
    absPath,
    title: parsed.meta.title,
    summary: parsed.meta.summary,
    tags: parsed.meta.tags,
    updated: parsed.meta.updated,
    outlinks: related.outlinks,
    backlinks: related.backlinks,
    content,
  };
}

function findH2SectionRange(lines, sectionTitle) {
  const target = sectionTitle.trim().toLowerCase();
  let startIdx = -1;
  let endIdx = lines.length;
  let inFence = false;
  let fenceMarker = "";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = /^\s*(```|~~~)/.exec(line);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fenceMatch[1];
      } else if (fenceMatch[1] === fenceMarker) {
        inFence = false;
        fenceMarker = "";
      }
      continue;
    }
    if (inFence) continue;

    const hMatch = /^(#{1,2})\s+(.+?)\s*$/.exec(line);
    if (hMatch) {
      const level = hMatch[1].length;
      const headingText = hMatch[2].trim().toLowerCase();
      if (startIdx === -1 && level === 2 && headingText === target) {
        startIdx = i;
      } else if (startIdx !== -1 && level <= 2) {
        endIdx = i;
        break;
      }
    }
  }

  return { startIdx, endIdx };
}

export function writeMemory({
  targetPath,
  content,
  mode = "append",
  title,
  summary,
  tags,
  section,
  scope = "global",
  workspacePath,
} = {}) {
  if (typeof content !== "string") {
    throw new Error("content must be a string.");
  }
  assertNoSecrets(content, title, summary);

  const config = loadConfig();
  let storeDir;
  if (scope === "workspace") {
    if (!config.enableWorkspaceMemory) {
      throw new Error("Workspace memory is disabled in config.");
    }
    storeDir = getWorkspaceMemoryDir(workspacePath);
    if (!storeDir) {
      throw new Error("workspacePath is required when scope is 'workspace'.");
    }
  } else if (scope === "global") {
    storeDir = config.globalMemoryDir;
    ensureGlobalStore(storeDir);
  } else {
    throw new Error(`Invalid write scope "${scope}": must be "global" or "workspace".`);
  }

  const { relPath, absPath } = resolveSafeStorePath(storeDir, targetPath);
  const validModes = new Set(["upsert", "append", "replace_section"]);
  if (!validModes.has(mode)) {
    throw new Error(`Invalid write mode "${mode}": must be upsert, append, or replace_section.`);
  }

  const today = todayIsoDate();
  const normalizedInput = content.replace(/\r\n/g, "\n").trim();
  const existed = fs.existsSync(absPath);
  const existingRaw = existed ? fs.readFileSync(absPath, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n") : "";
  const existingParsed = existed ? parseMarkdown(existingRaw, relPath) : null;

  const incomingParsed =
    mode === "upsert" && normalizedInput.startsWith("---\n") ? parseMarkdown(normalizedInput, relPath) : null;

  const mergedTags = Array.from(
    new Set([
      ...(existingParsed?.meta.tags || []),
      ...(incomingParsed?.meta.tags || []),
      ...parseTagList(tags),
    ])
  );
  // Filter out inline tags only? Wait: tags explicitly passed or from frontmatter stay in frontmatter.
  const finalMeta = {
    title:
      (typeof title === "string" && title.trim()) ||
      incomingParsed?.meta.title ||
      existingParsed?.meta.title ||
      path.basename(relPath, ".md"),
    summary:
      (typeof summary === "string" ? summary.trim() : undefined) ??
      (incomingParsed?.meta.summary || existingParsed?.meta.summary || ""),
    tags: mergedTags,
    updated: today,
  };

  let nextBody = "";
  if (mode === "upsert") {
    const rawBody = incomingParsed ? incomingParsed.body.trim() : normalizedInput;
    nextBody = rawBody;
  } else if (mode === "append") {
    const existingBody = existingParsed ? existingParsed.body.trimEnd() : `# ${finalMeta.title}`;
    const stampedBlock = `_Updated: ${today}_\n${normalizedInput}`;
    if (section && typeof section === "string" && section.trim()) {
      const secTitle = section.trim();
      const lines = existingBody.split("\n");
      const { startIdx, endIdx } = findH2SectionRange(lines, secTitle);
      if (startIdx === -1) {
        nextBody = `${existingBody}\n\n## ${secTitle}\n\n${stampedBlock}`;
      } else {
        const before = lines.slice(0, endIdx).join("\n").replace(/\s+$/, "");
        const after = lines.slice(endIdx).join("\n").replace(/^\s+/, "");
        nextBody = after ? `${before}\n\n${stampedBlock}\n\n${after}` : `${before}\n\n${stampedBlock}`;
      }
    } else {
      nextBody = existingBody ? `${existingBody}\n\n${stampedBlock}` : stampedBlock;
    }
  } else if (mode === "replace_section") {
    if (!section || typeof section !== "string" || !section.trim()) {
      throw new Error('mode "replace_section" requires a non-empty "section" name.');
    }
    const secTitle = section.trim();
    const existingBody = existingParsed ? existingParsed.body.trimEnd() : `# ${finalMeta.title}`;
    const lines = existingBody.split("\n");
    const { startIdx, endIdx } = findH2SectionRange(lines, secTitle);
    const replacementSection = `## ${secTitle}\n\n${normalizedInput}`;

    if (startIdx === -1) {
      nextBody = existingBody ? `${existingBody}\n\n${replacementSection}` : replacementSection;
    } else {
      const before = lines.slice(0, startIdx).join("\n").replace(/\s+$/, "");
      const after = lines.slice(endIdx).join("\n").replace(/^\s+/, "");
      const parts = [before, replacementSection, after].filter(Boolean);
      nextBody = parts.join("\n\n");
    }
  }

  const isMemoryMd = relPath.toLowerCase() === "memory.md";
  let fullFileText;
  if (isMemoryMd && !existed && !nextBody.includes("<!-- PINNED:START -->")) {
    fullFileText = `${serializeFrontmatter(finalMeta)}\n\n${nextBody.trim()}\n`;
  } else if (isMemoryMd && existed && !existingRaw.startsWith("---\n")) {
    // Preserve MEMORY.md without forcing YAML frontmatter if it originally had none
    fullFileText = `${nextBody.trim()}\n`;
  } else {
    fullFileText = `${serializeFrontmatter(finalMeta)}\n\n${nextBody.trim()}\n`;
  }

  fs.mkdirSync(storeDir, { recursive: true });
  atomicWriteUtf8(absPath, fullFileText);
  const indexStatus = syncStore(storeDir);

  return {
    ok: true,
    scope,
    path: relPath,
    absPath,
    mode,
    updated: today,
    indexStatus,
  };
}

export function deleteMemory({ targetPath, section, scope = "global", workspacePath } = {}) {
  const config = loadConfig();
  let storeDir;
  if (scope === "workspace") {
    storeDir = getWorkspaceMemoryDir(workspacePath);
    if (!storeDir) {
      throw new Error("workspacePath is required when scope is 'workspace'.");
    }
  } else if (scope === "global") {
    storeDir = config.globalMemoryDir;
    ensureGlobalStore(storeDir);
  } else {
    throw new Error(`Invalid delete scope "${scope}": must be "global" or "workspace".`);
  }

  const { relPath, absPath } = resolveSafeStorePath(storeDir, targetPath);
  const isMemoryMd = relPath.toLowerCase() === "memory.md";

  if (!fs.existsSync(absPath)) {
    throw new Error(`Memory file not found: ${relPath} (scope=${scope})`);
  }

  if (!section || !String(section).trim()) {
    if (isMemoryMd) {
      throw new Error("Refusing to delete MEMORY.md: the root index file is protected.");
    }
    fs.unlinkSync(absPath);
    const indexStatus = syncStore(storeDir);
    return {
      ok: true,
      scope,
      path: relPath,
      deleted: "file",
      indexStatus,
    };
  }

  const secTitle = String(section).trim();
  const raw = fs.readFileSync(absPath, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const parsed = parseMarkdown(raw, relPath);
  const lines = parsed.body.split("\n");
  const { startIdx, endIdx } = findH2SectionRange(lines, secTitle);
  if (startIdx === -1) {
    throw new Error(`Section "## ${secTitle}" not found in ${relPath}.`);
  }

  const before = lines.slice(0, startIdx).join("\n").replace(/\s+$/, "");
  const after = lines.slice(endIdx).join("\n").replace(/^\s+/, "");
  const nextBody = [before, after].filter(Boolean).join("\n\n");

  const nextMeta = { ...parsed.meta, updated: todayIsoDate() };
  const fullText =
    isMemoryMd && !raw.startsWith("---\n")
      ? `${nextBody.trim()}\n`
      : `${serializeFrontmatter(nextMeta)}\n\n${nextBody.trim()}\n`;

  atomicWriteUtf8(absPath, fullText);
  const indexStatus = syncStore(storeDir);

  return {
    ok: true,
    scope,
    path: relPath,
    deleted: `section:${secTitle}`,
    indexStatus,
  };
}

function getSingleStoreStatus(storeDir, scope, reindex) {
  if (!fs.existsSync(storeDir)) {
    return {
      scope,
      dir: storeDir,
      exists: false,
      fileCount: 0,
      chunkCount: 0,
      linkCount: 0,
      tags: {},
    };
  }

  const syncResult = syncStore(storeDir, { reindex });
  const db = openStoreDb(storeDir);
  try {
    const fileCount = db.prepare("SELECT COUNT(*) AS c FROM files").get().c;
    const chunkCount = db.prepare("SELECT COUNT(*) AS c FROM chunks").get().c;
    const linkCount = db.prepare("SELECT COUNT(*) AS c FROM links").get().c;

    const files = db.prepare("SELECT path, tags_json FROM files").all();
    const tagCounts = {};
    for (const f of files) {
      let parsedTags = [];
      try {
        parsedTags = JSON.parse(f.tags_json || "[]");
      } catch {
        parsedTags = [];
      }
      for (const t of parsedTags) {
        tagCounts[t] = (tagCounts[t] || 0) + 1;
      }
    }

    return {
      scope,
      dir: storeDir,
      exists: true,
      fileCount,
      chunkCount,
      linkCount,
      tags: tagCounts,
      syncResult,
    };
  } finally {
    db.close();
  }
}

export function getMemoryStatus({ reindex = false, scope = "all", workspacePath } = {}) {
  const config = loadConfig();
  const stores = resolveStores({ scope, workspacePath, config });
  const storeStatuses = stores.map((s) => {
    if (s.scope === "global") {
      ensureGlobalStore(s.dir);
    }
    return getSingleStoreStatus(s.dir, s.scope, reindex);
  });

  const totals = storeStatuses.reduce(
    (acc, s) => {
      acc.files += s.fileCount;
      acc.chunks += s.chunkCount;
      acc.links += s.linkCount;
      return acc;
    },
    { files: 0, chunks: 0, links: 0 }
  );

  return {
    config: {
      globalMemoryDir: config.globalMemoryDir,
      enableWorkspaceMemory: config.enableWorkspaceMemory,
      autoRecall: config.autoRecall,
    },
    totals,
    stores: storeStatuses,
  };
}

export function listIndexedFiles({ scope = "global", workspacePath } = {}) {
  const config = loadConfig();
  const stores = resolveStores({ scope, workspacePath, config });
  const results = [];
  for (const s of stores) {
    if (s.scope === "global") {
      ensureGlobalStore(s.dir);
      s.exists = fs.existsSync(s.dir);
    }
    if (!s.exists) continue;
    syncStore(s.dir);
    const db = openStoreDb(s.dir);
    try {
      const rows = db.prepare("SELECT path, title, summary, updated_at FROM files ORDER BY path ASC").all();
      for (const r of rows) {
        results.push({ scope: s.scope, ...r });
      }
    } finally {
      db.close();
    }
  }
  return results;
}
