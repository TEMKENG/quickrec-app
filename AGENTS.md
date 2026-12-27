# Instructions for all coding agents

Applies to this entire repository (`QuickRec`).

1. **Follow the ICM reading path strictly (< 8,000 tokens per step):** First [`AGENTS.md`](AGENTS.md) (L0) → [`agent.md`](agent.md) (L1 map) → only the area document linked there ([`docs/CONTEXT.md`](docs/CONTEXT.md), [`docs/DEVELOPER_GUIDE.md`](docs/DEVELOPER_GUIDE.md)) and the directly affected sources. Never read `docs/`, screenshots, build/target folders, or binary models wholesale.
2. **Code before docs:** Check `git status --short` before any work; on contradictions, the current code in the working tree wins (correct the docs). Historical reports and measurements (L4) are not a current test sign-off.
3. **Maintenance duty in the same change set:** Update the content of [`agent.md`](agent.md) only when structure, responsibilities, contracts, or check commands change. Leave no session logs and no ephemeral working-branch names in documents.
4. **Git and work discipline:** Protect existing local changes; no commit, push, merge, installer build, or release without an explicit request. Report executed and skipped checks honestly.

**Project-specific (`QuickRec`):** No unrequested real screen/camera recordings, large model/runtime downloads, or changes to user recordings (`Videos/QuickRec`). Preserve native Tauri IPC, shutdown, and `settings.json` backward compatibility; isolate tests via `QR_DIR`.

**Language:** All documentation is written in English. The app interface is German; quote its labels unchanged.

**Build:** Edit `src/app/*.js`; `npm run build` generates `ui/app.js` and `src/INDEX.md`. Run `npm run build:check` and `npm run test:affected`. Hook: `git config core.hooksPath .githooks`. For conflicts in generated files, resolve the parts and rebuild.

Follow the matching skill: [Change](skills/quickrec-aenderung/SKILL.md), [Documentation](skills/quickrec-doku/SKILL.md), [Self-test](skills/quickrec-selbsttest/SKILL.md), [Model update](skills/quickrec-modellupdate/SKILL.md), [Release](skills/quickrec-release/SKILL.md). Conventional Commits; the user's own Git identity, no AI trailers. New task = new session.

Create the working branch from `develop`. Check for conflicts with the target branch before the PR. Read large sources via `rg -n` and line windows. Match model size to the task, enable only the connectors you need, and keep test output short.
