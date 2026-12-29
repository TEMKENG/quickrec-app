---
name: quickrec-release
description: Prepare a QuickRec version for Windows, align version numbers, and check the requested installer.
---

# Prepare a release

1. Start from a clean, agreed state. Determine the version bump from the versioning policy in `CHANGELOG.md` and assign the entries under Unreleased to the version.

2. Align the version in `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`. Synchronize the project's own package versions in both lockfiles and check the diff for unintended dependency updates.

3. Run `npm ci`, `npm run build:check`, `npm run test:smoke`, and `cargo test --locked --manifest-path src-tauri/Cargo.toml`. Select native tests with an isolated recording folder according to AGENTS.md.

4. Before publication, scan the working tree and the complete history for secrets. The scanner (Secretlint) is installed by `npm ci`. Run from the repository root in a full checkout with current branches and tags:

   ```powershell
   npm run secret-scan
   if ($LASTEXITCODE -ne 0) { throw 'Check the working tree' }
   npm run secret-scan:history
   if ($LASTEXITCODE -ne 0) { throw 'Resolve the history scan' }
   ```

   The scan covers tracked and new files, but not files excluded by `.gitignore`. It recognizes known credential formats, private keys, and random-looking values assigned to names such as `token` or `password`. Read the release diff for anything else.

   A finding or scanner error stops the publication. Document only rule, path, and, if applicable, commit. For a confirmed finding, have the affected credentials revoked or rotated and scan again after the cleanup. Record version, checked commit, scope, and result.

5. If an installer is requested, run `npm run build:installer` on Windows and check the generated setup file in `installer/`. If publication is requested, align tag, version, changelog, and asset.
