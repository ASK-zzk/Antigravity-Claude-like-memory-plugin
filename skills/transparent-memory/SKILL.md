---
name: transparent-memory
description: Organize, search, update, and consolidate local transparent Markdown memory files with YAML frontmatter, [[wikilinks]], SQLite FTS5 indexing, MCP tools, and memory_cli.mjs.
---

# Transparent Memory Workflow

Use this skill when organizing, curating, consolidating, or debugging the local transparent Markdown memory store (`~/.gemini/memory/` for global memory, `<workspaceRoot>/.agents/memory/` for workspace-local memory).

## 1. File Organization & Frontmatter Conventions
- **Global Index (`MEMORY.md`)**:
  - `<!-- PINNED:START --> ... <!-- PINNED:END -->`: Human/agent curated high-priority summary. Never overwritten by auto-indexer; always indexed for search.
  - `<!-- INDEX:START --> ... <!-- INDEX:END -->`: Auto-maintained catalog of all `.md` files (`- [[slug]] — **Title** · summary *(tags, updated)*`). Do not hand-edit inside `INDEX`; edit each topic file's frontmatter instead.
- **Topic Notes (`*.md`)**:
  - Include YAML frontmatter with `title`, concise one-line `summary`, `tags: [...]`, and `updated: YYYY-MM-DD`.
  - Use H2 (`##`) sections cleanly so `append` and `replace_section` target specific sections without rewriting the whole file.
  - Connect related notes with Obsidian-style `[[slug]]` or `[[slug|alias]]` wikilinks.

## 2. MCP Tools vs CLI (`scripts/memory_cli.mjs`)
- **Inside Agent Turns (preferred)**: Use MCP tools exposed by `memory-engine`:
  - `memory_search` — Hybrid CJK + code FTS5 BM25 search with 1-hop `outlinks`/`backlinks`.
  - `memory_read` — Read full Markdown content, frontmatter, and link graph.
  - `memory_write` — Write with `mode: "append" | "replace_section" | "upsert"`, `scope: "global" | "workspace"`, and secret-leak guard.
  - `memory_delete` — Remove a section (`section`) or a non-`MEMORY.md` file.
  - `memory_status` — Inspect store counts/tags or pass `reindex: true`.
- **From Terminal / Maintenance** (from `~/.gemini/config/plugins/transparent-memory`):
  ```bash
  node --no-warnings scripts/memory_cli.mjs status --reindex
  node --no-warnings scripts/memory_cli.mjs search "透明文件"
  node --no-warnings scripts/memory_cli.mjs selftest
  ```

## 3. Direct Editing in VS Code or Obsidian
- Open `~/.gemini/memory/` directly as an Obsidian vault or VS Code folder.
- Any external edit, rename, or deletion is automatically detected via `(size, mtimeMs)` on the next `memory_search`, `memory_read`, `memory_status`, or `PreInvocation` hook turn, which incrementally re-indexes SQLite FTS5 and refreshes `MEMORY.md`'s `INDEX` block.
- `.gitignore` excludes `.index/` and `*.sqlite*` so derived indexes never clutter version control.

## 4. Periodic Consolidation & Deduplication
1. Run `memory_status` to check tag distribution and file/chunk counts.
2. Search overlapping topics with `memory_search` and read full files with `memory_read`.
3. Merge redundant bullets into canonical H2 sections using `memory_write` (`mode: "replace_section"` or `"upsert"`), update `summary` & `[[wikilinks]]`, and delete obsolete stub notes via `memory_delete`.
4. Never store API keys, tokens, or private keys (`sk-`, `ghp_`, `AIza`, `PRIVATE KEY` blocks are blocked automatically).

## 5. `/learn` Consolidation & Three-Tier Routing
When `/learn` is invoked (or when distilling session lessons), avoid dumping every finding into always-on Rules:
1. Run `memory_search` first to see whether the topic already exists in `~/.gemini/memory/` or `<workspaceRoot>/.agents/memory/`.
2. Route each takeaway to the right layer:
   - **Rules** (`GEMINI.md` / `AGENTS.md` / `.agents/rules/*.md`): short, strict behavioral guardrails required on every turn.
   - **Skills** (`skills/<name>/SKILL.md`): repeatable multi-step workflows, templates, or runbooks.
   - **Transparent Memory** (`memory_write`): debugging root causes, environment pitfalls, architectural rationale, and granular user/project preferences (zero always-on token cost; retrieved on demand via FTS5).
