# GitHub settings the CI and release changes need

The workflows in this repository cannot create environments, move secrets,
protect branches or switch Dependabot on. Those are settings on github.com,
and they are what makes the signing-key change real: **until step 1 is done
the release workflow stops at its first job** (the `release` environment has
no key to read), and a copy of the key left in the repository's own secrets
is still readable from any branch.

Do the steps in order. Each is in Settings of the repository unless noted.

## State on 2026-12-07

Set on github.com: the `release`, `updates`, `npm` and `microsoft-store`
environments (owner as required reviewer, `main` only, plus `v*` tags on `npm`),
fork pull request approval for all outside contributors, SHA pinning required,
Dependabot security updates, and a ruleset that stops `v*` tags from being
deleted or moved. `main` already blocks force pushes and deletion.

Not done:

- The signing key and its password are in neither the repository's secrets nor
  `release`. Add both to `release` before the first release (step 1).
- `main` does not require a pull request or status checks. GitHub refuses the
  GitHub Actions app as a bypass actor on a personal repository, and without it
  the version commit in `desktop.yml` would be rejected.
- The release dry run in step 7 needs the signing key first.

## 1. Signing key into the `release` environment (required, before the next release)

- [ ] **Environments, New environment, `release`.**
- [ ] Required reviewers: add yourself (and anyone else who may approve a release). Turn on "Prevent self-review" only if a second person exists; with one maintainer leave it off or nobody can approve.
- [ ] Deployment branches and tags: "Selected branches and tags", add `main` only.
- [ ] Environment secrets, add both, with the same values as today:
  - [ ] `TAURI_SIGNING_PRIVATE_KEY`
  - [ ] `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
- [ ] Only after the two are in the environment: **Secrets and variables, Actions**, delete the repository secrets of the same names. Check both are gone: a repository secret of that name would still be readable by every workflow.
- [ ] Leave `UPDATES_URL` and `UPDATER_PUBKEY` as repository **variables**. They are public values.
- [ ] Optional: if you suspect the key was read while it was repository-wide (anyone with write access could have pushed a branch that printed it), rotate it. Installed copies only trust the key they were built with, so a rotation means everyone reinstalls once ([UPDATES.md](./UPDATES.md), "Downloads fail their signature check"). Without a sign of misuse, rotating is not required.

What to expect: a release run now asks for approval at **four** points (the
`version` job, then each of the three platform builds in `build`), because
GitHub approves per job. A dry run asks the same and **must be started from
`main`**, since `release` only accepts that branch; that is the point.

## 2. The `updates` environment (already exists; tighten it)

- [ ] Required reviewers on `updates`, so every publish and every rollout change waits for you.
- [ ] Deployment branches: `main` only.
- [ ] `UPDATES_ADMIN_TOKEN` is an environment secret there, nowhere else.

## 3. Other environments

- [ ] `npm` and `microsoft-store` already gate their publish jobs. Confirm each has required reviewers and `main` as the only deployment branch (`npm.yml` is started on the release tag too: add `v*` as an allowed tag, or the publish waits forever).

## 4. Actions settings (Actions, General)

- [ ] Workflow permissions: **Read repository contents and packages permissions**. The workflows ask for what they need per job; this makes the default safe for any workflow added later.
- [ ] Fork pull request workflows: "Require approval for all outside collaborators".
- [ ] Policies (shown for repositories under an organisation, or for the account's Actions policies): "Require actions to be pinned to a full-length commit SHA". All workflows here already are, with the tag in a trailing comment.
- [ ] "Allow GitHub Actions to create and approve pull requests": leave off.

## 5. Protect `main` (Rules, Rulesets, New branch ruleset)

- [ ] Target `main`. Require a pull request before merging, and block force pushes and deletion.
- [ ] Require status checks, the ones from [ci.yml](../.github/workflows/ci.yml), by their job names. They appear in the picker only after a run:
  - `Typecheck, unit tests, static export`
  - `Browser smoke test`
  - `Rust shell (check, clippy, test)`
  - `No large binaries added`
- [ ] **Release conflict to resolve first.** `desktop.yml` commits the version bump straight to `main` as `github-actions[bot]`. A rule that requires pull requests blocks that push and the release fails after the version is chosen. Either add the GitHub Actions app to the ruleset's bypass list (Bypass list, Add bypass, GitHub Actions) or, if your plan does not offer it, keep "Require a pull request" off and rely on the status checks and the block on force pushes. Do not enable the strict rule and discover this at release time: test it with a `dry_run` first (dry runs do not push, so also read the push step before a real run).
- [ ] A second ruleset for tags: target `v*`, block deletion and updates, so a release tag cannot be moved after it is published (`desktop.yml` creates tags, so allow creation).

## 6. Dependabot (Settings, Advanced Security, or Code security)

- [ ] Dependency graph: on.
- [ ] Dependabot alerts: on.
- [ ] Dependabot security updates: on.
- [ ] Version updates come from [.github/dependabot.yml](../.github/dependabot.yml) once it is on `main`: weekly, grouped, majors left to you. The first run opens up to five pull requests per ecosystem.
- [ ] Secret scanning and push protection: on, if available for the repository.

## 7. After it is all set, prove it

- [ ] Open a pull request; all four checks run and pass.
- [ ] Run **Release desktop app (Tauri)** from `main` with `dry_run` on. Approve the four prompts. The Linux leg must pass "Prefer the host WebKitGTK in the AppImage": it now downloads appimagetool **1.9.1** and checks its SHA-256, where it used to fetch the moving `continuous` build. If that step fails on the new tool, the AppImage is the only thing affected; do not release until it passes.
- [ ] Run the same workflow from a **branch** other than `main`: the `version` job must be refused by the environment, with no secret in the log.
- [ ] Actions, **Dependency audit**, Run workflow. Both jobs pass (or you know why not).

## Things the repository changes already do (for review)

- The signing key is read only by jobs in `release` (`version`, `build`).
- Workflow permissions are `{}` at the top of `desktop.yml`; each job grants itself only `contents: write` (`version`, `build`), `contents: read` (`updates`) or `actions: write` (`npm`).
- The form inputs (`version`, `bump`, `dry_run`, channel, rollout, notes) reach the shell through `env:`, not by being pasted into script text.
- Every third-party action is pinned to a commit SHA, with the tag in a comment. Dependabot (github-actions) raises the pull requests that move them.
- appimagetool is pinned to 1.9.1 with its SHA-256. To change it: take the release's `digest` for `appimagetool-x86_64.AppImage` from `gh api repos/AppImage/appimagetool/releases/tags/<tag>`, and edit `APPIMAGETOOL_VERSION` and `APPIMAGETOOL_SHA256` together in `desktop.yml`.
- `requireSignedVersion` is on in the build overlay: see [UPDATES.md](./UPDATES.md), "Security notes".

## Still open (not done here)

- **Admin API on the public host.** `/v1/admin/*` is reachable on `updates.openscrgen.app`; moving it behind a private address is a Caddy and workflow change (proposal in UPDATES.md).
- **Server-side manifest check.** Re-hashing uploads and comparing each signature's version against the manifest (proposal in UPDATES.md).
- **Large files in history** ([REPO-HYGIENE.md](./REPO-HYGIENE.md)): needs a decision before any history rewrite.
- **vendored glib** ([VENDOR-GLIB.md](./VENDOR-GLIB.md)): first upstream review due by 2027-03-06.
