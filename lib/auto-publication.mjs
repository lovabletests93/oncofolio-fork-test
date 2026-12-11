import { findingErrors } from './registry.mjs';
import { parseJSON } from './schema.mjs';

const oid = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const maxRecordBytes = 16 * 1024;
const recordId = /^[a-z0-9][a-z0-9-]{1,63}$/;
const registryWorkflow = '.github/workflows/check-registry.yml';

async function tree(get, id) {
  if (!oid(id)) throw new Error('GitHub returned an invalid Git tree ID.');
  const result = await get(`/git/trees/${id}`);
  if (result.sha !== id || result.truncated || !Array.isArray(result.tree)) throw new Error('GitHub returned an incomplete Git tree.');
  const entries = new Map(result.tree.map(entry => [entry.path, entry]));
  if (entries.size !== result.tree.length) throw new Error('GitHub returned duplicate Git tree entries.');
  return entries;
}

async function changes(get, before, after) {
  const [left, right] = await Promise.all([tree(get, before), tree(get, after)]);
  return [...new Set([...left.keys(), ...right.keys()])].flatMap(name => {
    const old = left.get(name);
    const next = right.get(name);
    return old?.sha === next?.sha && old?.mode === next?.mode && old?.type === next?.type ? [] : [{ name, old, next }];
  });
}

async function addedRecord(get, base, head) {
  let trees = [base, head];
  for (const folder of ['registry', 'findings']) {
    const diff = await changes(get, ...trees);
    if (diff.length !== 1 || diff[0].name !== folder) return;
    const { old, next } = diff[0];
    if (old?.mode !== '040000' || next?.mode !== '040000') return;
    trees = [old.sha, next.sha];
  }
  const diff = await changes(get, ...trees);
  if (diff.length !== 1) return;
  const [{ name, old, next }] = diff;
  if (old || !recordId.test(name) || next?.mode !== '040000') return;
  const items = await tree(get, next.sha);
  const file = items.get('v1.json');
  if (items.size !== 1 || file?.mode !== '100644' || file.type !== 'blob' || !oid(file.sha) ||
      !Number.isSafeInteger(file.size) || file.size < 1 || file.size > maxRecordBytes) return;
  const blob = await get(`/git/blobs/${file.sha}`);
  if (blob.sha !== file.sha || blob.size !== file.size || blob.encoding !== 'base64' || typeof blob.content !== 'string') return;
  const bytes = Buffer.from(blob.content, 'base64');
  if (bytes.length !== file.size) return;
  try {
    const record = parseJSON(bytes);
    if (record?.id === name) return record;
  } catch { /* Invalid bundles stay on the review path. */ }
}

function safeForPilot(record, registry) {
  return record && record.version === 1 && record.state === 'Published' && record.synthetic === true &&
    record.computed === false && record.predictionClaim === false && record.type === 'Hypothesis' &&
    record.origin === 'Exploratory' && !registry.versions.has(record.id) &&
    findingErrors(record, registry).length === 0 && record.artifacts.length === 0 &&
    !record.relationships?.length && !record.figure?.measurements && !record.methods.workflow &&
    record.sources.every(source => source.access === 'synthetic' && registry.sourceVersions.has(`${source.id}@${source.version}`));
}

export async function publicationCandidate({ get, repository, base, run, actorIds, registry }) {
  if (run?.event !== 'pull_request' || run?.conclusion !== 'success' || run?.path !== registryWorkflow ||
      !oid(base) || !oid(run.head_sha) || !Number.isSafeInteger(run.head_repository?.id) ||
      typeof run.head_repository.owner?.login !== 'string' || typeof run.head_branch !== 'string' || !actorIds.size) return;

  const headName = encodeURIComponent(`${run.head_repository.owner.login}:${run.head_branch}`);
  const open = await get(`/pulls?state=open&base=main&head=${headName}&per_page=2`);
  if (open.length !== 1 || !Number.isSafeInteger(open[0].number) || open[0].number < 1) return;
  const number = open[0].number;
  const pull = await get(`/pulls/${number}`);
  if (pull.state !== 'open' || pull.draft !== false || pull.mergeable !== true || pull.base?.repo?.full_name !== repository ||
      pull.base.ref !== 'main' || pull.base.sha !== base || pull.head?.sha !== run.head_sha ||
      pull.head.repo?.id !== run.head_repository.id || pull.head.ref !== run.head_branch ||
      pull.user?.type !== 'User' || !Number.isSafeInteger(pull.user.id) || !actorIds.has(String(pull.user.id)) ||
      pull.labels?.some(label => label.name === 'manual-review')) return;

  const [current, originalCommit, proposedCommit] = await Promise.all([
    get('/git/ref/heads/main'), get(`/git/commits/${base}`), get(`/git/commits/${run.head_sha}`),
  ]);
  if (current.object?.sha !== base || originalCommit.sha !== base || proposedCommit.sha !== run.head_sha ||
      proposedCommit.parents?.length !== 1 || proposedCommit.parents[0].sha !== base) return;
  const record = await addedRecord(get, originalCommit.tree?.sha, proposedCommit.tree?.sha);
  if (!safeForPilot(record, registry)) return;
  const reviews = await get(`/pulls/${number}/reviews?per_page=100`);
  if (reviews.length >= 100 || reviews.some(review => review.state === 'CHANGES_REQUESTED')) return;
  return { number, base, head: run.head_sha };
}

export function publicationRulesReady(rules) {
  return rules.some(checks => checks.type === 'required_status_checks' && Number.isSafeInteger(checks.ruleset_id) &&
    checks.parameters?.strict_required_status_checks_policy === true &&
    checks.parameters.required_status_checks?.some(check => check.context === 'registry' && check.integration_id === 15368) &&
    ['deletion', 'non_fast_forward'].every(type => rules.some(rule => rule.type === type && rule.ruleset_id === checks.ruleset_id)) &&
    rules.some(rule => rule.type === 'pull_request' && rule.ruleset_id === checks.ruleset_id &&
      rule.parameters?.required_approving_review_count === 0 && rule.parameters.required_review_thread_resolution === true) &&
    rules.some(rule => rule.type === 'pull_request' && rule.ruleset_id !== checks.ruleset_id &&
      rule.parameters?.required_approving_review_count >= 1 && rule.parameters.require_last_push_approval === true &&
      rule.parameters.dismiss_stale_reviews_on_push === true));
}
