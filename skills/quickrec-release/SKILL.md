---
name: quickrec-release
description: Prepare a QuickRec version for Windows, align version numbers, and check the requested installer.
---

# Prepare a release

1. Start from a clean, agreed state. Determine the version bump from the versioning policy in `CHANGELOG.md` and assign the entries under Unreleased to the version.

2. Align the version in `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`. Synchronize the project's own package versions in both lockfiles and check the diff for unintended dependency updates.

3. Run `npm ci`, `npm run build:check`, `npm run test:smoke`, and `cargo test --locked --manifest-path src-tauri/Cargo.toml`. Select native tests with an isolated recording folder according to AGENTS.md.

4. Before publication, check the release commit and the local working state with Gitleaks 8. Run from the repository root in a full checkout with current branches and tags:

   ```powershell
   gitleaks version
   gitleaks git --log-opts="--all" --redact=100 .
   if ($LASTEXITCODE -ne 0) { throw 'Resolve the history scan' }
   gitleaks dir --redact=100 .
   if ($LASTEXITCODE -ne 0) { throw 'Check the working directory' }
   ```

   A finding or scanner error stops the publication. Document only rule, path, and, if applicable, commit. For a confirmed finding, have the affected credentials revoked or rotated and scan again after the cleanup. Record version, checked commit, scope, and result.

5. If an installer is requested, run `npm run build:installer` on Windows and check the generated setup file in `installer/`. If publication is requested, align tag, version, changelog, and asset.
