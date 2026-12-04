# QuickRec documentation

Choose documentation by audience:

| Document | Audience | Purpose |
|---|---|---|
| [User Guide](USER_GUIDE.md) | English-speaking users | Short overview of installing and using QuickRec |
| [Anwenderhandbuch](ANWENDERHANDBUCH.md) | Deutschsprachige Anwender | Ausführliche Bedienung, Einstellungen und Fehlerhilfe |
| [Developer Guide](DEVELOPER_GUIDE.md) | Developers and maintainers | Architecture, build, tests, settings, and contribution workflow |
| [Changelog](../CHANGELOG.md) | Users and maintainers | Release history and planned changes using Semantic Versioning |
| [Implementation report](IMPLEMENTATION_REPORT.md) | Project stakeholders | Current implementation status and known limitations |
| [Feature discovery](FEATURE_DISCOVERY.md) | Project stakeholders | Innovation candidates and selected feature |
| [ASR benchmark](performance/ASR_MODEL_BENCHMARK.md) | Users and developers | Benchmark methodology and verified results |

## User documentation versus Anwenderdokumentation

These are separate audience-facing documents, not two names for the same file:

- The English **User Guide** is a concise start page for English-speaking users.
- The German **Anwenderhandbuch** is the detailed practical guide for operating the Windows application.
- Technical implementation details belong in the **Developer Guide**, not in either user-facing manual.

When behavior changes, update the developer guide and the relevant user-facing manual. Do not document planned or experimental behavior as generally available; use the changelog and implementation report to flag work in progress.

Current application screenshots are stored in [screenshots/](screenshots/). They are captured from the running QuickRec app by `tools/screenshots.ps1`; review them before publishing documentation.
