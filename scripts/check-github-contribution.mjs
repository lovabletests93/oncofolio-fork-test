import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const registryCLI = fileURLToPath(new URL('./registry.mjs', import.meta.url));
const shaPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function checkOptions(eventName, event, configuredReviewers) {
  if (eventName === 'pull_request') {
    const request = event.pull_request;
    if (!request) throw new Error('Missing pull_request in the GitHub event.');
    const baseRepository = request.base?.repo?.full_name?.toLowerCase();
    const headRepository = request.head?.repo?.full_name?.toLowerCase();
    const author = request.user?.login?.toLowerCase();
    const reviewers = configuredReviewers.toLowerCase().split(/[\s,]+/).filter(Boolean);
    const canReview = Boolean(baseRepository && baseRepository === headRepository && author &&
      (request.author_association === 'OWNER' || reviewers.includes(author)));
    return { base: request.base?.sha, canReview };
  }
  if (eventName === 'push') {
    if (event.forced === true && event.ref === 'refs/heads/main' && shaPattern.test(event.after ?? '')) {
      const commit = execFileSync('git', ['rev-list', '--parents', '-1', 'HEAD'], { encoding: 'utf8' }).trim();
      if (commit === event.after) {
        const entries = execFileSync('git', ['ls-files', '-z', '--', 'registry'], { encoding: 'utf8' }).split('\0').filter(Boolean);
        if (entries.every(path => path === 'registry/.gitkeep')) return { base: '0'.repeat(event.after.length), canReview: true };
      }
    }
    return { base: event.before, canReview: true };
  }
  throw new Error(`Unsupported GitHub event ${eventName}.`);
}

try {
  const eventName = process.env.GITHUB_EVENT_NAME;
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const { base, canReview } = checkOptions(eventName, event, process.env.ONCOFOLIO_REVIEWERS ?? '');
  if (typeof base !== 'string' || !shaPattern.test(base)) throw new Error('Missing or invalid base commit SHA in the GitHub event.');
  const firstPush = eventName === 'push' && /^0+$/.test(base);
  if (!firstPush && /^0+$/.test(base)) throw new Error('A pull request needs an existing base commit.');
  const args = firstPush ? ['check'] : ['check', base];
  const result = spawnSync(process.execPath, [registryCLI, ...args], {
    stdio: 'inherit',
    env: { ...process.env, ONCOFOLIO_REVIEWER: canReview ? '1' : '0' },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
