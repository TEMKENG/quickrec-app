# QuickRec Documentation Index

- **For coding agents (ICM entry):** Start at [../AGENTS.md](../AGENTS.md) → [../agent.md](../agent.md) → [CONTEXT.md](CONTEXT.md). Do not load every file in `docs/`.

| Document | Layer / Audience | Purpose |
|---|---|---|
| [DEVELOPER_GUIDE.md](DEVELOPER_GUIDE.md) | L3 · Developers & agents | Native/IPC/ASR/AI contracts, pinned hashes, UI tokens, tests, release rules |
| [USER_GUIDE.md](USER_GUIDE.md) | User manual (EN) | Concise English installation and usage overview |
| [ANWENDERHANDBUCH.md](ANWENDERHANDBUCH.md) | User manual (DE) | Detailed German operational guide and troubleshooting |
| [../CHANGELOG.md](../CHANGELOG.md) | Release log | SemVer history and `Unreleased` changes |
| [IMPLEMENTATION_REPORT.md](IMPLEMENTATION_REPORT.md) | L4 · Historical report | ASR, Meeting Mode, and local AI implementation status & boundaries |
| [UI_UX_DESIGN.md](UI_UX_DESIGN.md) | L3 · Design & UX | Current “Sucher” design concept, components, responsive rules, accessibility |
| [UI_UX_REDESIGN_REPORT.md](UI_UX_REDESIGN_REPORT.md) | L4 · Historical report | Graphite Studio redesign verification, screenshots, and limits ([audit](UI_UX_AUDIT.md)) |
| [FEATURE_DISCOVERY.md](FEATURE_DISCOVERY.md) | L4 · Historical decision | Feature discovery matrix for local meeting action items |
| [performance/ASR_MODEL_BENCHMARK.md](performance/ASR_MODEL_BENCHMARK.md) | L4 · Benchmark spec | Planned ASR hardware benchmark protocol (no measured values yet) |

 English (`USER_GUIDE.md`) and German (`ANWENDERHANDBUCH.md`) manuals serve separate audiences; keep technical internals in `DEVELOPER_GUIDE.md` and flag experimental limits honestly. Application screenshots live in `screenshots/` (captured via `tools/screenshots.ps1`).
