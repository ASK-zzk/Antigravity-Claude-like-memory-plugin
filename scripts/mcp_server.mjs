import {
  getMemoryStatus,
  listIndexedFiles,
  readMemory,
  searchMemory,
  writeMemory,
  deleteMemory,
} from "./memory_core.mjs";

const TOOLS = [
  {
    name: "memory_search",
    description:
      "搜索本地透明 Markdown 记忆（支持中英文混合 FTS5 BM25 检索、标签过滤、全局与工作区双作用域及 1-hop [[wikilink]] 关联）。Search local transparent Markdown memories with CJK+code FTS5 BM25 ranking.",
    annotations: {
      title: "Search Memories",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query text (Chinese, English, code symbols, or keywords)." },
        scope: {
          type: "string",
          enum: ["all", "global", "workspace"],
          default: "all",
          description: "Memory store scope to search.",
        },
        workspacePath: { type: "string", description: "Workspace root directory for .agents/memory lookup." },
        tags: {
          oneOf: [
            { type: "string", description: "Comma-separated tags to require." },
            { type: "array", items: { type: "string" }, description: "List of tags to require." },
          ],
        },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 8, description: "Max results to return." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "memory_read",
    description:
      "读取指定 Markdown 记忆文件的完整内容、Frontmatter 元数据以及出链/反向链接。Read full Markdown content, frontmatter, outlinks, and backlinks.",
    annotations: {
      title: "Read Memory",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative memory path or slug (e.g. 'preferences' or 'debugging.md')." },
        scope: {
          type: "string",
          enum: ["global", "workspace"],
          default: "global",
          description: "Target store scope.",
        },
        workspacePath: { type: "string", description: "Workspace root directory when scope is 'workspace'." },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "memory_write",
    description:
      "写入或更新透明 Markdown 记忆文件（支持 upsert / append / replace_section），自动防密钥泄露并同步 SQLite 索引与 MEMORY.md 目录。Write or update a Markdown memory note.",
    annotations: {
      title: "Write Memory",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative memory path or slug (e.g. 'preferences.md' or 'topics/wsl.md')." },
        content: { type: "string", description: "Markdown content to write or append." },
        mode: {
          type: "string",
          enum: ["upsert", "append", "replace_section"],
          default: "append",
          description: "Write mode: upsert (replace body), append (timestamped append), or replace_section (replace ## section).",
        },
        title: { type: "string", description: "Optional YAML frontmatter title." },
        summary: { type: "string", description: "Optional concise one-line summary for MEMORY.md catalog." },
        tags: {
          oneOf: [
            { type: "string", description: "Comma-separated tags." },
            { type: "array", items: { type: "string" }, description: "Array of tags." },
          ],
        },
        section: { type: "string", description: "H2 section heading (required for replace_section, optional for append)." },
        scope: {
          type: "string",
          enum: ["global", "workspace"],
          default: "global",
          description: "Store scope: 'global' (~/.gemini/memory) or 'workspace' (<workspaceRoot>/.agents/memory).",
        },
        workspacePath: { type: "string", description: "Workspace root directory when scope is 'workspace'." },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "memory_delete",
    description:
      "删除指定记忆文件或其中的某个 H2 章节（受保护的 MEMORY.md 不允许整文件删除），并同步更新索引。Delete a memory note or H2 section.",
    annotations: {
      title: "Delete Memory",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative memory path or slug." },
        section: { type: "string", description: "Optional H2 section heading to remove instead of deleting the whole file." },
        scope: {
          type: "string",
          enum: ["global", "workspace"],
          default: "global",
          description: "Target store scope.",
        },
        workspacePath: { type: "string", description: "Workspace root directory when scope is 'workspace'." },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "memory_status",
    description:
      "查看透明记忆库状态（文件数、分块数、wikilink 数量、标签分布及索引路径），可选触发全量重建索引。Inspect memory store status or reindex.",
    annotations: {
      title: "Memory Store Status",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        reindex: { type: "boolean", default: false, description: "Force full SQLite FTS5 reindex from Markdown files." },
        scope: {
          type: "string",
          enum: ["all", "global", "workspace"],
          default: "all",
          description: "Store scope to inspect.",
        },
        workspacePath: { type: "string", description: "Workspace root directory." },
      },
      additionalProperties: false,
    },
  },
];

function sendMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendResult(id, result) {
  sendMessage({ jsonrpc: "2.0", id, result });
}

function sendError(id, code, message, data) {
  const error = data !== undefined ? { code, message, data } : { code, message };
  sendMessage({ jsonrpc: "2.0", id, error });
}

function handleToolCall(name, args = {}) {
  switch (name) {
    case "memory_search":
      return searchMemory({
        query: args.query,
        scope: args.scope || "all",
        workspacePath: args.workspacePath,
        tags: args.tags,
        limit: args.limit ?? 8,
      });
    case "memory_read":
      return readMemory({
        targetPath: args.path,
        scope: args.scope || "global",
        workspacePath: args.workspacePath,
      });
    case "memory_write":
      return writeMemory({
        targetPath: args.path,
        content: args.content,
        mode: args.mode || "append",
        title: args.title,
        summary: args.summary,
        tags: args.tags,
        section: args.section,
        scope: args.scope || "global",
        workspacePath: args.workspacePath,
      });
    case "memory_delete":
      return deleteMemory({
        targetPath: args.path,
        section: args.section,
        scope: args.scope || "global",
        workspacePath: args.workspacePath,
      });
    case "memory_status":
      return getMemoryStatus({
        reindex: Boolean(args.reindex),
        scope: args.scope || "all",
        workspacePath: args.workspacePath,
      });
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function handleRequest(req) {
  if (!req || typeof req !== "object") {
    sendError(null, -32600, "Invalid Request");
    return;
  }

  const isNotification = req.id === undefined;
  const { id, method, params } = req;

  if (isNotification) {
    // Notifications such as notifications/initialized must not produce a response.
    return;
  }

  try {
    switch (method) {
      case "initialize": {
        const protocolVersion =
          params && typeof params.protocolVersion === "string" && params.protocolVersion
            ? params.protocolVersion
            : "2024-11-05";
        sendResult(id, {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: {
            name: "transparent-memory",
            version: "1.0.0",
          },
        });
        break;
      }

      case "ping": {
        sendResult(id, {});
        break;
      }

      case "tools/list": {
        sendResult(id, { tools: TOOLS });
        break;
      }

      case "tools/call": {
        const toolName = params?.name;
        const toolArgs = params?.arguments || {};
        try {
          const data = handleToolCall(toolName, toolArgs);
          sendResult(id, {
            content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
            isError: false,
          });
        } catch (err) {
          sendResult(id, {
            content: [{ type: "text", text: `Error: ${err?.message || String(err)}` }],
            isError: true,
          });
        }
        break;
      }

      case "resources/list": {
        const files = listIndexedFiles({ scope: "global" });
        // Ensure MEMORY.md appears first if present
        files.sort((a, b) => {
          if (a.path === "MEMORY.md") return -1;
          if (b.path === "MEMORY.md") return 1;
          return a.path.localeCompare(b.path);
        });
        const resources = files.map((f) => ({
          uri: `memory://global/${f.path}`,
          name: f.title || f.path,
          description: f.summary || `Global memory file ${f.path}`,
          mimeType: "text/markdown",
        }));
        sendResult(id, { resources });
        break;
      }

      case "resources/read": {
        const uri = params?.uri;
        if (typeof uri !== "string" || !uri.startsWith("memory://global/")) {
          sendError(id, -32602, `Invalid resource URI: ${uri}`);
          break;
        }
        const relPath = uri.slice("memory://global/".length);
        const data = readMemory({ targetPath: relPath, scope: "global" });
        sendResult(id, {
          contents: [
            {
              uri,
              mimeType: "text/markdown",
              text: data.content,
            },
          ],
        });
        break;
      }

      default: {
        sendError(id, -32601, `Method not found: ${method}`);
        break;
      }
    }
  } catch (err) {
    sendError(id, -32603, err?.message || "Internal error");
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");

process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newlineIdx;
  while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
    const rawLine = buffer.slice(0, newlineIdx).replace(/\r$/, "").trim();
    buffer = buffer.slice(newlineIdx + 1);
    if (!rawLine) continue;
    try {
      const parsed = JSON.parse(rawLine);
      handleRequest(parsed);
    } catch {
      sendError(null, -32700, "Parse error");
    }
  }
});

process.stdin.on("end", () => {
  const trailing = buffer.replace(/\r$/, "").trim();
  if (trailing) {
    try {
      const parsed = JSON.parse(trailing);
      handleRequest(parsed);
    } catch {
      sendError(null, -32700, "Parse error");
    }
  }
  process.exit(0);
});

process.on("uncaughtException", (err) => {
  process.stderr.write(`[transparent-memory-mcp] fatal: ${err?.stack || err}\n`);
  process.exit(1);
});
