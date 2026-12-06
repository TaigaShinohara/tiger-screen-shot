// Stops big binaries from entering the repository again.
//
//   node scripts/check-large-files.mjs [--base <ref>] [--max-mb 5] [--staged]
//
// Looks only at files a change adds or modifies, never at what is already
// tracked, so the existing videos do not fail every run. By default it
// compares HEAD with the merge base of <ref> (CI passes the pull request's
// base). `--staged` checks what is about to be committed, for a pre-commit
// hook (docs/REPO-HYGIENE.md).
//
// A file that really has to be committed can be listed in
// `.large-files-allowed`, one path per line, with the reason in a comment.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(name);
  return at === -1 ? fallback : args[at + 1];
};
const maxBytes = Number(flag('--max-mb', '5')) * 1024 * 1024;
const staged = args.includes('--staged');
const base = flag('--base', 'origin/main');

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

let changed;
let sizeOf;
if (staged) {
  changed = git('diff', '--cached', '--name-only', '--diff-filter=AM', '-z').split('\0').filter(Boolean);
  sizeOf = (file) => Number(git('cat-file', '-s', `:${file}`));
} else {
  const mergeBase = git('merge-base', base, 'HEAD').trim();
  changed = git('diff', '--name-only', '--diff-filter=AM', '-z', `${mergeBase}`, 'HEAD').split('\0').filter(Boolean);
  sizeOf = (file) => Number(git('cat-file', '-s', `HEAD:${file}`));
}

const allowed = new Set(
  fs.existsSync('.large-files-allowed')
    ? fs
        .readFileSync('.large-files-allowed', 'utf8')
        .split('\n')
        .map((line) => line.replace(/#.*/, '').trim())
        .filter(Boolean)
    : []
);

const tooBig = changed
  .filter((file) => !allowed.has(file))
  .map((file) => ({ file, bytes: sizeOf(file) }))
  .filter(({ bytes }) => bytes > maxBytes);

if (tooBig.length) {
  console.error(`These files are over ${maxBytes / 1024 / 1024} MB:`);
  for (const { file, bytes } of tooBig) console.error(`  ${(bytes / 1024 / 1024).toFixed(1)} MB  ${file}`);
  console.error('Keep rendered video and other large binaries out of git: attach them to a release or use Git LFS (docs/REPO-HYGIENE.md).');
  process.exit(1);
}
console.log(`No added or changed file is over ${maxBytes / 1024 / 1024} MB (${changed.length} checked).`);
