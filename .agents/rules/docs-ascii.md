---
trigger: glob
globs:
  - "README.md"
  - "LICENSE"
  - "examples/**/*.md"
  - ".github/workflows/*.yml"
---

# Documentation Formatting (ASCII-Only)

- Use plain 7-bit ASCII only in `README.md`, `LICENSE`, `examples/**/*.md`, and `.github/workflows/*.yml` (matching `tests/test_repo_docs.mjs`).
- Do not include Unicode emojis, decorative symbols, em-dashes, or non-ASCII arrows/bullets (use `-`, `*`, `--`, `->`, and plain text instead).
