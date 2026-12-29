# docs - ICM documentation catalog for QuickRec

One job: route agents straight to the active developer reference (`DEVELOPER_GUIDE.md`) and keep the user guide, measurements, and screenshots out of the default context.

## Inputs
- Reference (as needed): `../AGENTS.md`
- Reference (as needed): `../agent.md`

Do NOT load: [USER_GUIDE.md](USER_GUIDE.md), [performance/TRANSCRIPT_AI_BENCHMARK.md](performance/TRANSCRIPT_AI_BENCHMARK.md), or `screenshots/` unless the task explicitly concerns user-facing text or model measurements. Load [UI_UX_DESIGN.md](UI_UX_DESIGN.md) only for UI work.

## Process
1. Map the task via [../agent.md](../agent.md); for technology, IPC, pinned model hashes, UI tokens, versioning, and test runs use only [DEVELOPER_GUIDE.md](DEVELOPER_GUIDE.md).
2. For user-visible changes, update the matching section in `USER_GUIDE.md` and `../CHANGELOG.md` (`Unreleased`).
3. Write in English and quote German UI labels unchanged. Do not enter ephemeral working-branch names, invented checksums/benchmarks, or session logs.

## Outputs
- Targeted maintenance of `DEVELOPER_GUIDE.md` and `../agent.md` (plus user guide and `../CHANGELOG.md` for feature changes).

GitHub Pages is built from `zensical.toml` and published after pushes to main and develop; `index.md` is the start page.

## Check
`python -m zensical build --strict --clean` checks the website build.
`python scripts/check_docs.py` checks all relative Markdown links, `#anchors`, `@pointers`, `## Inputs` paths, and the ban on ephemeral working-branch references.
