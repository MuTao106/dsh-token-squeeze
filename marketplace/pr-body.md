Adds [`dsh-token-squeeze`](https://github.com/MuTao106/dsh-token-squeeze) to `tools`.

It is a host plugin that hooks `tools/post-execute` and shrinks every tool result before the model reads it — four steps, each one optional:

- **denoise** — strips terminal escape sequences, collapses runs of blank lines and folds a long run of identical lines into one line plus a repeat count.
- **reshape** — JSON Lines become a record table, deeply indented JSON is minified, and aligned console tables keep head/tail rows plus an omitted-rows marker.
- **budget** — anything still over `budgetChars` keeps its head and tail and says how much was dropped.
- **dedupe** — a result identical to an earlier call in the same session (same tool, same canonical args, same bytes) is replaced by a pointer to that earlier call id.

Two invariants keep it safe: the replacement is only applied when it is strictly shorter, and only the model-visible `content` is rewritten — the programmatic `value` a PTC program sees is never touched. Text that is dropped is spilled to disk first and the path is printed in the notice line, so nothing is unrecoverable.

Checklist from contributing.md:

- [x] `package.json` declares `dsh.bundle.patch` pointing at `cordis.patch.yml`
- [x] `dsh-plugin` topic on the repo
- [x] repo older than one day
- [x] `description.en` is a single line ending with a period, no marketing claims
- [x] category `tools` — it changes tool output, not the UI or the model

Entry file: `data/plugins/MuTao106__dsh-token-squeeze.yml`.
