import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { publicationCandidate, publicationRulesReady } from '../lib/auto-publication.mjs';
import { loadRegistry } from '../lib/registry.mjs';

const repository = process.env.GITHUB_REPOSITORY ?? '';
const readToken = process.env.GH_TOKEN;
const publisherToken = process.env.ONCOFOLIO_PUBLISH_TOKEN;

async function request(path, { method = 'GET', token = readToken, body } = {}) {
  const response = await fetch(`https://api.github.com/repos/${repository}${path}`, {
    method, redirect: 'error', signal: AbortSignal.timeout(10_000), body: body && JSON.stringify(body),
    headers: {
      Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28',
    },
  });
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status} for ${method}.`);
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > 4 * 1024 * 1024) throw new Error('GitHub response exceeds the publication limit.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

try {
  const operation = process.argv[2];
  if (!['inspect', 'publish'].includes(operation) || process.env.GITHUB_EVENT_NAME !== 'workflow_run' ||
      !/^[\w.-]+\/[\w.-]+$/.test(repository) || !readToken) throw new Error('Run this command from the trusted publication workflow.');
  const mode = process.env.ONCOFOLIO_AUTO_PUBLISH_MODE;
  if (!['observe', 'publish'].includes(mode) || (operation === 'publish' && (mode !== 'publish' || !publisherToken))) {
    throw new Error('Automatic publication is disabled for this operation.');
  }
  if (operation === 'publish' && !publicationRulesReady(await request('/rules/branches/main'))) {
    throw new Error('The publication and independent review rulesets are required before merging.');
  }
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const base = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (base !== process.env.GITHUB_SHA || event.repository?.full_name !== repository) throw new Error('Unexpected base checkout or repository.');
  const actorIds = new Set((process.env.ONCOFOLIO_AUTO_PUBLISH_ACTOR_IDS ?? '').split(/[\s,]+/).filter(id => /^[1-9]\d*$/.test(id)));
  const candidate = await publicationCandidate({ get: request, repository, base, run: event.workflow_run, actorIds, registry: loadRegistry() });
  if (!candidate) console.log('The submission stays on the maintainer review path.');
  else if (operation === 'inspect') {
    appendFileSync(process.env.GITHUB_OUTPUT, 'eligible=true\n');
    console.log(`PR #${candidate.number} is eligible for automatic publication.`);
  } else {
    const result = await request(`/pulls/${candidate.number}/merge`, {
      method: 'PUT', token: publisherToken, body: { sha: candidate.head, merge_method: 'squash' },
    });
    if (result.merged !== true) throw new Error('GitHub did not accept the merge. The proposal stays open for review.');
    console.log(`Published PR #${candidate.number}.`);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
