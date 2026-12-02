# Transparent Memory Policy

Local human-editable Markdown memory lives at `~/.gemini/memory/` (global) and optionally `<workspaceRoot>/.agents/memory/` (workspace).

## Recall Before Acting
- Read any `[transparent-memory]` digest or hint injected on the current turn.
- When user preferences, past debugging lessons, or project decisions may apply, call `memory_search` first and `memory_read` for full details and `[[wikilink]]` context.

## Save Durable Knowledge Proactively
- Save durable user preferences, explicit corrections, recurring root causes/workarounds, and key architectural decisions via `memory_write` (prefer `append` or `replace_section` on existing topic notes; create a new topic `.md` only when distinct).
- Use `scope: "global"` for cross-project habits/pitfalls and `scope: "workspace"` for repo-specific conventions.
- Use clear `title`, concise `summary`, relevant `tags`, and `[[wikilinks]]` to related notes.

## /learn & Knowledge Routing
- During `/learn` or end-of-task capture, call `memory_search` first to avoid duplicating existing notes or bloating always-on Rules.
- Route strict always-on guardrails -> **Rules** (`GEMINI.md` / `.agents/rules/`), multi-step SOPs -> **Skills**, and debugging root causes, environment pitfalls, architectural rationale, or preferences -> `memory_write`.

## Safety & Hygiene
- **Never** write API keys, tokens, passwords, private keys, or sensitive credentials into memory files.
- Never overwrite `<!-- PINNED:START -->...<!-- PINNED:END -->` in `MEMORY.md` or delete `MEMORY.md`.
