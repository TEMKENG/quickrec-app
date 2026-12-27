---
name: quickrec-aenderung
description: Implement QuickRec features and bug fixes in the frontend or Rust backend and check them selectively.
---

# Implement a change

1. Detect other people's changes with `git status -sb`. Use a working branch created from `develop`. In `agent.md`, pick the row for the affected area.

2. Find frontend symbols with `rg -n <symbol> src/INDEX.md`. Change the matching part under `src/app/` and generate bundle and index together with `npm run build`. For Rust changes, check the related IPC contract in the developer guide.

3. Run `npm run build:check`. `npm run test:affected` prints a command. Run it and, on failures, investigate only the affected test.

4. For user-visible changes, apply the `changelog-pflege` skill from `~/.agents/skills/changelog-pflege/SKILL.md`. When contracts change, update the task router. In the PR, list executed and skipped checks.
