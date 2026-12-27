---
trigger: glob
globs:
  - "**/weave.md"
description: "Enforces WeaveMX's closed 7-key YAML frontmatter schema strictly on weave.md pipeline and worker status manifests."
---

# Antigravity Rule: Closed `weave.md` YAML Frontmatter

**Context:** Creating, reading, serializing, or modifying YAML frontmatter in WeaveMX `weave.md` status manifests (`runs/<context_slug>/weave.md` and `runs/<context_slug>/.../agents/<agent_id>/weave.md`). This rule applies **exclusively** to `weave.md` status manifests and does **not** restrict standard frontmatter in worker definitions (`.agent/agents/*.md`), protocol skills (`SKILL.md`), Cursor rules (`.mdc`), or user Markdown deliverables.
**Goal:** Prevent parameter bloat, token waste, and AI-hallucinated metadata in `weave.md` state files.

## 1. The Closed `weave.md` Schema Constraint
- `weave.md` frontmatter is **strictly closed** (`weave_init` and `weave_update` enforce this schema on disk).
- You are **strictly forbidden** from adding unapproved frontmatter keys (e.g., `is_completed`, `progress`, `success`, `retry_count`, `flags`) to `weave.md`.
- If a user explicitly asks to extend the `weave.md` schema itself, confirm before modifying `ALLOWED_FRONTMATTER_KEYS`:
  > *"I propose adding `[key_name]` to the `weave.md` frontmatter schema for [reason]. May I add this parameter?"*

## 2. Minimalist `weave.md` Frontmatter Philosophy
`weave.md` frontmatter is strictly for **identity, lifecycle state, and port routing**, NEVER for derived booleans or narrative logs:
- **NO Derived Booleans**: Never invent booleans like `is_completed`, `has_outputs`, or `file_exists`. Consuming code and orchestrators derive state directly from raw values (`status: "completed"`, `outputs: ["file.md"]`).
- **NO Narrative / Progress Logs**: Never put descriptions, progress notes, or summaries into `weave.md` frontmatter. Timestamped progress notes belong exclusively in the Markdown body via `weave_update`'s `progress` parameter.
- **NO Meta Wrappers**: Never add wrapper keys like `success: true` or `error: null`.

## 3. WeaveMX `weave.md` Immutable 7-Key Contract
Every WeaveMX `weave.md` file contains ONLY these 7 allowed frontmatter keys and NO others:
1. `type`: (`"agent"` | `"orchestrator"`)
2. `status`: (lifecycle slug)
3. `instructions_file`: (path to agent's `.md` instruction file, or omitted)
4. `inputs`: (multi-line YAML list of input file paths, or omitted)
5. `outputs`: (multi-line YAML list of output file paths, or `[]`)
6. `conversation_id`: (persisted worker or stage subagent handle string, or omitted)
7. `updated_at`: (ISO 8601 timestamp string)
