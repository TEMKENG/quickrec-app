---
name: quickrec-release
description: Prepare a QuickRec version for Windows, align version numbers, and check the requested installer.
---

# Prepare a release

1. Start from a clean, agreed state on the current `main` branch. Fetch the remote first and verify that local `main` is synchronized with `origin/main`. Never prepare or publish a release directly from `develop` or another feature branch.

2. Create a dedicated release branch from `main` (for example, `release/0.5.0`). Determine the version bump from the versioning policy in `CHANGELOG.md` and assign the entries under `Unreleased` to the version.

3. Align the version in `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`. Synchronize the project's own package versions in both lockfiles and check the diff for unintended dependency updates.

4. Run `npm ci`, `npm run build:check`, `npm run test:smoke`, and `cargo test --locked --manifest-path src-tauri/Cargo.toml`. Select native tests with an isolated recording folder according to AGENTS.md.

5. Before publication, scan the working tree and the complete history for secrets. The scanner (Secretlint) is installed by `npm ci`. Run from the repository root in a full checkout with current branches and tags:

   ```powershell
   npm run secret-scan
   if ($LASTEXITCODE -ne 0) { throw 'Check the working tree' }
   npm run secret-scan:history
   if ($LASTEXITCODE -ne 0) { throw 'Resolve the history scan' }
   ```

   The scan covers tracked and new files, but not files excluded by `.gitignore`. It recognizes known credential formats, private keys, and random-looking values assigned to names such as `token` or `password`. Read the release diff for anything else.

   A finding or scanner error stops the publication. Document only rule, path, and, if applicable, commit. For a confirmed finding, have the affected credentials revoked or rotated and scan again after the cleanup. Record version, checked commit, scope, and result.

6. If an installer is requested, run `npm run build:installer` on Windows and check the generated setup file in `installer/`.

7. Commit the release preparation on the release branch and push it. Open a pull request from the release branch into `main`. Do not merge directly with `git merge`, and do not push release commits directly to `main`. Include the version, checks, secret-scan results, and any installer result in the PR description.

8. Wait for the PR checks and required review to pass, then merge the PR into `main` using the repository's configured merge method. Confirm that the resulting `main` commit contains the release preparation and that `main` is synchronized with `origin/main`.

9. Only after the PR has been merged, create and push the matching annotated tag (for example, `v0.5.0`) on the resulting `main` commit. If publication is requested, create the GitHub release from that tag and align the release notes and assets with the changelog. Never tag a release branch or `develop`.
