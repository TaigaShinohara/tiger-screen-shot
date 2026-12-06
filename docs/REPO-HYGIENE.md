# Repository size and large files

## State on 2026-12-06

- The pack is about 830 MiB. Tracked `.mp4` files total about 342 MB:
  `promo/out/` (4 files, the biggest 63 MB), `promo-i18n/out/`, and
  `website/assets/video/`.
- `promo/` and `promo-i18n/` are render outputs (`npm run render`). They can be
  rebuilt from source; they do not need to live in git.
- Nothing here was rewritten. Removing a file from a later commit does not
  shrink the clone: the old blobs stay in history.

## What is in place now

- `.gitignore` ignores `/osg/out/`.
- `scripts/check-large-files.mjs` fails a pull request that **adds or
  changes** a file over 5 MB (job `repo-hygiene` in
  [ci.yml](../.github/workflows/ci.yml)). Files already tracked do not trip it.
  A file that must be committed goes in `.large-files-allowed` with a comment
  saying why.
- The same script works as a local pre-commit hook:

  ```bash
  printf '#!/bin/sh\nexec node scripts/check-large-files.mjs --staged\n' > .git/hooks/pre-commit
  chmod +x .git/hooks/pre-commit
  ```

## Proposals (not done; each needs a decision)

**1. Stop tracking the render outputs, keep history (cheap, safe).**
Add `/promo/out/` and `/promo-i18n/out/` to `.gitignore` (the comment
`# /promo/out/` in `.gitignore` shows it was once considered) and run
`git rm -r --cached promo/out promo-i18n/out`. New clones still download the
old blobs, but the repository stops growing. Anything the website uses from
`website/assets/video/` has to move first (next item).

**2. Serve the website videos from release assets or object storage.**
Upload `website/assets/video/*.mp4` as assets of a GitHub release (for example a
`media-1` release) or to the VPS or a bucket, and point the pages at that URL.
Then untrack them as in 1. The directory cannot simply move: `website/` links to
these files, so each reference changes in the same commit.

**3. Git LFS for what must stay in the tree.**
`git lfs track "*.mp4" "*.mov"` and commit `.gitattributes`. This only affects
files added from then on; the existing blobs stay in normal history unless
migrated. GitHub's free LFS quota is 1 GiB of storage and 1 GiB per month of
bandwidth, which these files would nearly fill in one clone-heavy month, so
prefer proposal 2 for large public media.

**4. Remove the videos from history (destructive; needs a separate go-ahead).**
`git filter-repo --path promo/out --path promo-i18n/out --path website/assets/video --invert-paths`
(after proposals 1 and 2 have moved what is still needed) would bring the pack
to a fraction of its size. It rewrites every commit hash, so: every open PR and
branch must be rebased or recreated, every worktree and clone must be
re-cloned, tags and releases that point at old commits need re-creating, the
update workflow's tag checks (`v*`) are affected, and GitHub keeps the old
objects reachable through pull-request refs and its caches until support is
asked to run garbage collection. Nobody should do this unannounced, and not
while a release or another fixing session is in flight.

Recommended order: 1 and 2 now, 3 only if some media has to be in the tree, 4
only if clone size becomes a real problem.
