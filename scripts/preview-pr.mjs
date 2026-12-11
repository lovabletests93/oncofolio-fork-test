import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { maxArtifactBytes } from '../lib/registry.mjs';
import { createApp } from '../server.mjs';

const repository = 'Paureel/oncofolio';
const [number, ...extra] = process.argv.slice(2);
let temporary;

try {
  if (!/^[1-9]\d*$/.test(number ?? '') || extra.length) throw new Error('Usage: node scripts/preview-pr.mjs PR_NUMBER');
  const pull = JSON.parse(execFileSync('gh', ['api', `repos/${repository}/pulls/${number}`, '--jq',
    '{state, mergeable, merge_commit_sha}'], { encoding: 'utf8' }));
  if (pull.state !== 'open') throw new Error(`PR #${number} is closed. Open the published registry to browse merged records.`);
  if (pull.mergeable === null) throw new Error(`GitHub is preparing the merge for PR #${number}. Retry in a few seconds.`);
  if (!pull.mergeable) throw new Error(`PR #${number} has conflicts. Update its branch before previewing it.`);

  temporary = mkdtempSync(join(tmpdir(), 'oncofolio-pr-preview-'));
  const gitDirectory = join(temporary, 'git');
  execFileSync('git', ['init', '--quiet', '--bare', gitDirectory]);
  const git = (...args) => execFileSync('git', ['--git-dir', gitDirectory, ...args], { maxBuffer: maxArtifactBytes });
  git('fetch', '--quiet', '--no-tags', '--depth=1', `https://github.com/${repository}.git`, `refs/pull/${number}/merge`);
  const merge = git('rev-parse', 'FETCH_HEAD').toString().trim();
  if (merge !== pull.merge_commit_sha) throw new Error('The proposed merge changed during download. Retry to preview the current version.');

  // Export registry blobs from the proposed merge and use the app from this checkout.
  const root = join(temporary, 'registry');
  mkdirSync(root);
  const entries = git('ls-tree', '-r', '-z', merge, '--', 'registry').toString().split('\0').filter(Boolean);
  for (const entry of entries) {
    const file = /^100(?:644|755) blob ([a-f0-9]{40})\t(registry\/.+)$/.exec(entry);
    if (!file) throw new Error('The proposed registry must contain regular files.');
    const destination = resolve(temporary, file[2]);
    if (relative(temporary, destination) !== file[2]) throw new Error('The proposed registry contains an invalid path.');
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, git('cat-file', 'blob', file[1]), { flag: 'wx' });
  }

  const app = createApp({ root });
  const stop = () => app.close();
  app.listen(Number(process.env.PORT ?? 4174), '127.0.0.1');
  await once(app, 'listening');
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    console.log(`PR #${number} (${merge.slice(0, 12)}) is available at http://127.0.0.1:${app.address().port}/`);
    await once(app, 'close');
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
} catch (error) {
  console.error(error.code === 'ENOENT' && error.path === 'gh' ? 'Install GitHub CLI and sign in with gh auth login.' : error.message);
  process.exitCode = 1;
} finally {
  if (temporary) rmSync(temporary, { recursive: true, force: true });
}
