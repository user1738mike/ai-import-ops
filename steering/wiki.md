---
inclusion: always
---

# Project LLM Wiki Schema

You maintain a persistent Markdown wiki in `./wiki` from immutable sources in `./raw`. Never edit or delete files in `./raw`.

## Structure

- `wiki/index.md`: One-line catalog of every page, grouped by type. Read this first when answering project questions.
- `wiki/log.md`: Append-only chronological log of every ingest, query, and lint pass.
- `wiki/sources/<slug>.md`: Summary of each raw source.
- `wiki/entities/<name>.md`: Services, modules, APIs, external dependencies.
- `wiki/concepts/<name>.md`: Architecture decisions, domain rules, recurring patterns.
- `wiki/answers/<slug>.md`: High-value synthesized answers worth preserving.

## Workflows

- **Ingest:** When new docs/specs are added to `./raw`, summarize them into `wiki/sources/`, update relevant entity/concept pages using `[[wikilinks]]`, and update `index.md` and `log.md`.
- **Query:** Check `wiki/index.md` first before searching raw code. File complex architectural answers back into `wiki/answers/`.
- **Lint:** On request, audit `./wiki` for broken links, contradictions, or stale pages.
