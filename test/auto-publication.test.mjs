import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { publicationCandidate, publicationRulesReady } from '../lib/auto-publication.mjs';
import { loadRegistry, readJSON } from '../lib/registry.mjs';

const repository = 'example/oncofolio';
const base = '1'.repeat(40);
const head = '2'.repeat(40);
const id = number => number.toString(16).padStart(40, '0');
const folder = (path, number) => ({ path, sha: id(number), mode: '040000', type: 'tree' });
const file = (path, number) => ({ path, sha: id(number), mode: '100644', type: 'blob' });
const registry = loadRegistry(fileURLToPath(new URL('./fixtures/registry/', import.meta.url)));
const pathForTree = number => `/git/trees/${id(number)}`;

function fixture() {
  const record = {
    ...readJSON(new URL('../examples/finding.json', import.meta.url)),
    id: 'qa-proposed-hypothesis', state: 'Published',
    sources: [registry.current.get('cdx-006-organoid-notes').sources[0]],
  };
  const branch = 'codex/synthetic-publication';
  const run = {
    event: 'pull_request', conclusion: 'success', path: '.github/workflows/check-registry.yml',
    head_sha: head, head_branch: branch, head_repository: { id: 33, owner: { login: 'example-fork' } },
  };
  const pull = {
    state: 'open', draft: false, mergeable: true, base: { ref: 'main', repo: { full_name: repository }, sha: base },
    head: { ref: branch, repo: { id: 33 }, sha: head }, user: { id: 42, type: 'User', login: 'tester' }, labels: [],
  };
  const reviews = [];
  const makeTree = (number, ...entries) => [pathForTree(number), { sha: id(number), tree: entries, truncated: false }];
  const responses = new Map([
    ['/pulls?state=open&base=main&head=example-fork%3Acodex%2Fsynthetic-publication&per_page=2', [{ number: 7 }]],
    ['/pulls/7', pull], ['/pulls/7/reviews?per_page=100', reviews],
    ['/git/ref/heads/main', { object: { sha: base } }],
    [`/git/commits/${base}`, { sha: base, tree: { sha: id(10) } }],
    [`/git/commits/${head}`, { sha: head, parents: [{ sha: base }], tree: { sha: id(11) } }],
    makeTree(10, folder('registry', 12), folder('.github', 20)),
    makeTree(11, folder('registry', 13), folder('.github', 20)),
    makeTree(12, folder('findings', 14), folder('artifacts', 21)),
    makeTree(13, folder('findings', 15), folder('artifacts', 21)),
    makeTree(14, folder('cdx-006-organoid-notes', 22)),
    makeTree(15, folder('cdx-006-organoid-notes', 22), folder(record.id, 16)),
    makeTree(16, file('v1.json', 17)),
  ]);
  const calls = [];
  const get = async path => {
    calls.push(path);
    assert.ok(responses.has(path), `Unexpected GitHub request ${path}`);
    return responses.get(path);
  };
  const actorIds = new Set(['42']);
  function evaluate() {
    const bytes = Buffer.from(JSON.stringify(record));
    const blob = { sha: id(17), size: bytes.length, encoding: 'base64', content: bytes.toString('base64') };
    const [entry] = responses.get(pathForTree(16)).tree;
    entry.size ??= bytes.length;
    responses.set(`/git/blobs/${id(17)}`, blob);
    return publicationCandidate({ get, repository, base, run, actorIds, registry });
  }
  return { evaluate, record, pull, run, responses, reviews, calls, actorIds };
}

test('selects the exact commit from a passing eligible fork proposal', async () => {
  const scenario = fixture();
  assert.deepEqual(await scenario.evaluate(), { number: 7, base, head });
  assert.ok(scenario.calls.includes(`/git/blobs/${id(17)}`));
});

const manualReview = {
  'an account without an allowlisted GitHub ID': ({ pull }) => { pull.user.id = 43; },
  'a proposal with an empty publisher allowlist': ({ actorIds }) => { actorIds.clear(); },
  'a draft': ({ pull }) => { pull.draft = true; },
  'an explicit maintainer hold': ({ pull }) => { pull.labels = [{ name: 'manual-review' }]; },
  'changes requested by a reviewer': ({ reviews }) => { reviews.push({ state: 'CHANGES_REQUESTED' }); },
  'an unrelated successful workflow': ({ run }) => { run.path = '.github/workflows/other.yml'; },
  'an unsuccessful check': ({ run }) => { run.conclusion = 'failure'; },
  'a newer pull request head': ({ pull }) => { pull.head.sha = id(52); },
  'an advanced main ref': ({ responses }) => { responses.get('/git/ref/heads/main').object.sha = id(52); },
  'an older parent in the proposed commit': ({ responses }) => { responses.get(`/git/commits/${head}`).parents = [{ sha: id(52) }]; },
  'a workflow tree change': ({ responses }) => { responses.get(pathForTree(11)).tree[1].sha = id(52); },
  'an artifact tree change': ({ responses }) => { responses.get(pathForTree(13)).tree[1].sha = id(52); },
  'a change to another finding': ({ responses }) => { responses.get(pathForTree(15)).tree[0].sha = id(52); },
  'a symlink instead of a regular record': ({ responses }) => { responses.get(pathForTree(16)).tree[0].mode = '120000'; },
  'a record over the byte limit': ({ responses }) => { responses.get(pathForTree(16)).tree[0].size = 16 * 1024 + 1; },
  'real data claimed in the public record': ({ record }) => { record.synthetic = false; },
  'a new source declaration': ({ record }) => { record.sources = [{ ...record.sources[0], id: 'unfamiliar-source' }]; },
  'altered metadata for a known source': ({ record }) => { record.sources = [{ ...record.sources[0], title: 'Different manifest' }]; },
};

for (const [description, change] of Object.entries(manualReview)) {
  test(`keeps ${description} in maintainer review`, async () => {
    const scenario = fixture();
    change(scenario);
    assert.equal(await scenario.evaluate(), undefined);
  });
}

test('stops when GitHub returns an incomplete tree', async () => {
  const scenario = fixture();
  scenario.responses.get(pathForTree(11)).truncated = true;
  await assert.rejects(scenario.evaluate(), /incomplete Git tree/);
});

test('requires strict checks and an independent review ruleset before enabling a merge', () => {
  const rules = [
    { type: 'required_status_checks', ruleset_id: 1, parameters: {
      strict_required_status_checks_policy: true, required_status_checks: [{ context: 'registry', integration_id: 15368 }],
    } },
    { type: 'deletion', ruleset_id: 1 },
    { type: 'non_fast_forward', ruleset_id: 1 },
    { type: 'pull_request', ruleset_id: 1, parameters: { required_approving_review_count: 0, required_review_thread_resolution: true } },
    { type: 'pull_request', ruleset_id: 2, parameters: {
      required_approving_review_count: 1, require_last_push_approval: true, dismiss_stale_reviews_on_push: true,
    } },
  ];
  assert.equal(publicationRulesReady(rules), true);
  assert.equal(publicationRulesReady([]), false);
  assert.equal(publicationRulesReady(rules.slice(0, -1)), false);
  assert.equal(publicationRulesReady(rules.map(rule => ({ ...rule, ruleset_id: 1 }))), false);
  rules[0].parameters.required_status_checks[0].integration_id = 99;
  assert.equal(publicationRulesReady(rules), false);
});
