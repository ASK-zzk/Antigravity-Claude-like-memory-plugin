# Transparent Memory (`transparent-memory`)

<p align="center">
  <img src="assets/logo.svg" width="96" height="96" alt="Transparent Memory Logo" />
</p>

一个受 Claude Code 透明本地记忆理念启发的 **Antigravity 插件**：将长期记忆以人类可读、可随时编辑的纯文本 **Markdown + YAML Frontmatter + `[[wikilinks]]`** 保存在本地，使用零外部依赖的 **Node.js 内置 `node:sqlite` FTS5** 引擎提供中英文混合 BM25 毫秒级检索、自动目录维护与渐进式上下文召回。

> **Quick Start (EN)**: Local-first transparent Markdown memory plugin for Antigravity. Zero npm dependencies (`node:sqlite` FTS5), hybrid CJK + code BM25 search, `[[wikilink]]` graph, MCP tools + resources, progressive `PreInvocation` recall hook, and optional per-workspace `.agents/memory/` isolation.

---

## 核心特性 / Features

- **透明纯文本存储**：全局记忆默认位于 `~/.gemini/memory/`，每个主题均为标准 `.md` 文件（YAML Frontmatter + H2 章节 + `[[wikilink]]` 双向链接），可直接用 **Obsidian** 或 **VS Code** 打开编辑。
- **零依赖 SQLite FTS5 混合检索**：基于 Node.js 内置 `node:sqlite`，结合单字 + 二元切片（CJK bigram）与代码标识符拆分（`camelCase` / `snake_case` / `kebab-case`），实现中英文与符号混合 BM25 精准排序。
- **自动维护 `MEMORY.md` 双区索引**：
  - `<!-- PINNED:START --> ... <!-- PINNED:END -->`：人工或 Agent 置顶摘要，自动索引器永不覆盖，且始终参与检索。
  - `<!-- INDEX:START --> ... <!-- INDEX:END -->`：引擎自动同步所有主题笔记的 `[[slug]]`、`title`、`summary`、`tags` 与更新日期。
- **`[[wikilink]]` 1-hop 关联图谱**：索引并查询出链（`outlinks`）与反向链接（`backlinks`）。
- **渐进式 `PreInvocation` 自动召回**：
  - 首轮对话注入精简版 `MEMORY.md` 摘要（默认 `<= 45` 行 / `<= 1800` 字符）与 Top-K 命中。
  - 后续轮次不重复刷屏 `MEMORY.md`，仅在命中高置信度新记忆时注入 `<= 6` 行的轻量提示。
  - 支持通过 `skipInputMarkers` 跳过特定子对话/内部调用，避免污染上下文。
- **双作用域隔离**：全局记忆 `~/.gemini/memory/` 会在首次访问时自动初始化；工作区记忆 `<workspaceRoot>/.agents/memory/` 仅在显式 `memory_write(..., scope: "workspace")` 时创建。
- **安全护栏**：拒绝路径穿越（`../`、绝对路径），并自动拦截常见 API Key / PAT / Private Key 写入。

---

## 环境要求 / Prerequisites

- **Antigravity**（支持 Plugin / MCP / `PreInvocation` Hooks）
- **Node.js >= 22.5**（推荐 **Node.js v24+**，需内置 `node:sqlite` 模块）
- 零第三方 npm 依赖，无需 `npm install`

---

## 安装 / Installation

### macOS / Linux

```bash
git clone https://github.com/ASK-zzk/Antigravity-Claude-like-memory-plugin.git ~/.gemini/config/plugins/transparent-memory
```

### Windows (PowerShell)

```powershell
git clone https://github.com/ASK-zzk/Antigravity-Claude-like-memory-plugin.git "$env:USERPROFILE\.gemini\config\plugins\transparent-memory"
```

安装完成后运行自检验证环境（无需手动创建 `~/.gemini/memory/`，首次调用会自动初始化）：

```bash
cd ~/.gemini/config/plugins/transparent-memory
node --no-warnings scripts/memory_cli.mjs selftest
```

---

## 免弹窗权限配置 / Permission Grants

Antigravity 出于安全策略限制，默认会在首次调用插件 MCP 工具时弹出权限确认（且 `mcp_config.json` 不支持插件内静默跳过）。你可以任选以下两种方式配置一次即可全局免弹窗：

- **方式一（弹窗直接放行）**：首次弹出 `Allow using this MCP tool?` 时选择 **Yes, and always allow**。
- **方式二（Settings 一次性放行）**：打开 Antigravity 左侧 **Settings → Global Settings → Permission Grants → MCP Tools**，在 Allow 规则中添加（**不要**在桌面端 MCP Tools 输入框外层套 `mcp(...)`）：

  ```text
  transparent-memory_memory-engine/*
  ```

  如果希望保留删除记忆（`memory_delete`）时的弹窗确认、仅自动放行查询与写入，可改用以下 4 条规则：

  ```text
  transparent-memory_memory-engine/memory_search
  transparent-memory_memory-engine/memory_read
  transparent-memory_memory-engine/memory_status
  transparent-memory_memory-engine/memory_write
  ```

  > 如果使用的是 Antigravity CLI 的统一 `/permissions` 规则命令，则对应写法为 `mcp(transparent-memory_memory-engine/*)`。

> **Note (EN)**: To avoid repeated MCP approval prompts, choose **Yes, and always allow** on prompt, or add `transparent-memory_memory-engine/*` (without `mcp(...)` wrapper) under **Settings → Global Settings → Permission Grants → MCP Tools** (`mcp(transparent-memory_memory-engine/*)` is only for CLI `/permissions`).

---

## 记忆库目录结构 / Store Layout

```text
~/.gemini/memory/
├── .gitignore          # 自动忽略 .index/ 与 *.sqlite*
├── .index/
│   └── memory.sqlite   # 派生的 SQLite FTS5 索引（可随时删除并重建）
├── MEMORY.md           # 双区总览（PINNED 人工置顶区 + INDEX 自动目录区）
├── preferences.md      # 示例：用户偏好（可自由增删主题文件）
└── debugging.md        # 示例：排错经验
```

### 在 Obsidian / VS Code 中直接编辑

你可以直接将 `~/.gemini/memory/` 作为 **Obsidian Vault** 或 **VS Code 工作区**打开：
- 自由新增、修改、重命名或删除 `.md` 文件。
- 无需手动刷新索引：下一次调用 `memory_search`、`memory_read`、`memory_status` 或触发 `PreInvocation` Hook 时，引擎会自动比对 `(size, mtimeMs)` 完成增量同步并更新 `MEMORY.md` 的 `INDEX` 区块。

---

## MCP 工具 / MCP Tools

插件通过 `scripts/mcp_server.mjs` 暴露 `memory-engine` MCP 服务（含 `memory://global/<path>` 只读资源）：

| 工具名 | 说明 | 主要参数 |
| :--- | :--- | :--- |
| `memory_search` | 中英文混合 FTS5 BM25 检索 + 标签过滤 + 1-hop `[[wikilink]]` 关联 | `query`, `scope` (`all`/`global`/`workspace`), `tags`, `limit`, `workspacePath` |
| `memory_read` | 读取完整 Markdown 内容、Frontmatter 元数据与出链/反链 | `path`, `scope` (`global`/`workspace`), `workspacePath` |
| `memory_write` | 写入或更新记忆（支持 `append` / `replace_section` / `upsert`），带密钥拦截 | `path`, `content`, `mode`, `title`, `summary`, `tags`, `section`, `scope`, `workspacePath` |
| `memory_delete` | 删除指定 H2 章节（`section`）或整篇记忆文件（受保护的 `MEMORY.md` 除外） | `path`, `section`, `scope`, `workspacePath` |
| `memory_status` | 查看各作用域文件数、分块数、链接数与标签分布，可选全量重建索引 | `reindex`, `scope`, `workspacePath` |

### CLI 维护命令

```bash
node --no-warnings scripts/memory_cli.mjs status --reindex
node --no-warnings scripts/memory_cli.mjs search "透明文件"
node --no-warnings scripts/memory_cli.mjs read MEMORY.md
node --no-warnings scripts/memory_cli.mjs selftest
```

---

## 与 `/learn` 三层分流联动 / `/learn` Integration

本插件会自动与 Antigravity 原生 `/learn` 命令联动：触发 `/learn` 时，`PreInvocation` Hook 与全局规则会引导 Agent 先执行 `memory_search` 查重，再按经验类型自动分流，避免把大量排错细节塞满常驻上下文：

| 沉淀内容类型 | 归档去向 | 适用原因 |
| :--- | :--- | :--- |
| **硬性行为红线 / 全局规范** | **Rules**（`GEMINI.md` / `.agents/rules/`） | 短小精炼，每轮必守 |
| **多步操作流程 / SOP 模板** | **Skills**（`skills/<name>/SKILL.md`） | 渐进式披露，按任务触发 |
| **排错根因、环境踩坑、架构背景、细分偏好** | **Transparent Memory**（`memory_write`） | **0 常驻开销**，支持无限积累与 FTS5 按需检索 |

---

## 配置说明 / Configuration (`config.json`)

```json
{
  "globalMemoryDir": "~/.gemini/memory",
  "enableWorkspaceMemory": true,
  "autoRecall": {
    "enabled": true,
    "injectCatalogOnFirstTurn": true,
    "maxCatalogLines": 45,
    "turnRecallTopK": 3,
    "minQueryChars": 6,
    "learnRouting": true,
    "skipInputMarkers": ["[CONTEXT_AUTOSPLIT_CHILD]"]
  }
}
```

- `globalMemoryDir`：全局记忆根目录，支持 `~` 家目录展开，也可通过环境变量 `TRANSPARENT_MEMORY_DIR` 覆盖。
- `enableWorkspaceMemory`：是否允许检索和写入工作区记忆 `<workspaceRoot>/.agents/memory/`。
- `autoRecall.enabled`：是否启用 `PreInvocation` 自动召回 Hook。
- `autoRecall.injectCatalogOnFirstTurn`：首轮对话是否注入精简版 `MEMORY.md` 摘要。
- `autoRecall.maxCatalogLines`：首轮摘要注入的最大行数。
- `autoRecall.turnRecallTopK`：每轮自动召回的最大记忆条数。
- `autoRecall.minQueryChars`：触发自动检索的最小用户输入字符数。
- `autoRecall.learnRouting`：是否在检测到 `/learn` 指令时注入三层分流与查重提示（默认 `true`）。
- `autoRecall.skipInputMarkers`：当用户输入包含列表中的任意标记字符串时，Hook 跳过注入并直接返回 `{}`。

---

## License

[MIT License](LICENSE) © 2026 ASK-zzk
