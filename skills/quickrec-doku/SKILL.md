---
name: quickrec-doku
description: Update the QuickRec user guide, developer reference, and the documentation published with MkDocs.
---

# Maintain documentation

1. Determine the audience in `docs/CONTEXT.md`. Write everything in English and quote German UI labels unchanged. Describe usage in `docs/USER_GUIDE.md`, technical contracts in `docs/DEVELOPER_GUIDE.md`; keep `agent.md` short. Verify statements about available features against the current code.

2. For new public pages, check the navigation in `mkdocs.yml` and the entry in `docs/index.md`. Edit sources under `docs/`. The build generates `site/`.

3. Run `python scripts/check_docs.py`. Then, with the dependencies from `requirements-docs.txt`, run `python -m mkdocs build --strict`.

4. In the PR, check the Documentation workflow. After a requested merge or push to main or develop, check the deployment job if publication is part of the task.
