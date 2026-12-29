---
name: quickrec-doku
description: Update the QuickRec user guide, developer reference, and the documentation published with Zensical.
---

# Maintain documentation

1. Determine the audience in `docs/CONTEXT.md`. Write everything in English and quote German UI labels unchanged. Describe usage in `docs/USER_GUIDE.md`, technical contracts in `docs/DEVELOPER_GUIDE.md`; keep `agent.md` short. Verify statements about available features against the current code.

2. For new public pages, check the navigation in `zensical.toml` and the entry in `docs/index.md`. Edit sources under `docs/`. The build generates `site/`. Link to files outside `docs/` (such as `CHANGELOG.md`) with the full GitHub URL on `develop`; the website cannot resolve `../`.

3. Run `python scripts/check_docs.py`; it also reports navigation pages that do not exist, which Zensical itself does not. Then, with the dependencies from `requirements-docs.txt`, run `python -m zensical build --strict --clean`.

4. In the PR, check the Documentation workflow. After a requested merge or push to main or develop, check the deployment job if publication is part of the task.
