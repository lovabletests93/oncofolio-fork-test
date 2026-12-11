import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessmentSchema, findingSchema, parseJSON, schemaErrors } from './schema.mjs';

export const defaultRoot = fileURLToPath(new URL('../registry/', import.meta.url));
export const maxArtifactBytes = 8 * 1024 * 1024;
export const publishedStates = new Set(['Published', 'Revised', 'Superseded', 'Withdrawn']);
export const dimensions = assessmentSchema.properties.dimension.enum;
export const types = findingSchema.properties.type.enum;
export const profiles = {
  'general-v1': { title: 'General record checks', status: 'available', scope: 'Schema, version references, source metadata, local SHA-256 receipts and exact source matches.' },
  'source-overlap-v1': { title: 'Source overlap', status: 'available', scope: 'Flags the same declared underlying study and known mirrors. Unknown overlap stays unknown.' },
  'numeric-evidence-v1': { title: 'Numerical evidence format', status: 'available', scope: 'Checks the ordering of supplied intervals and the presence of computation metadata. Values are contributor-supplied.' },
  'specialist-v1': { title: 'Specialist science checks', status: 'unavailable', scope: 'Modality-specific statistical and biological review is recorded through scoped assessments.' },
  'platform-replay-v1': { title: 'Platform replay', status: 'unavailable', scope: 'Independent executions take place on contributor compute and can be recorded by maintainers.' },
};

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const readJSON = path => parseJSON(readFileSync(path));

function uniqueBy(items, key, label, errors) {
  if (new Set(items.map(item => item[key])).size !== items.length) errors.push(`Duplicate ${label}.`);
}

export function artifactBytes(root, hash) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid artifact hash.');
  const directory = join(root, 'artifacts');
  const path = join(directory, hash);
  if (!lstatSync(directory).isDirectory()) throw new Error('Invalid artifact directory.');
  const file = lstatSync(path);
  if (!file.isFile() || file.size > maxArtifactBytes) throw new Error('Expected a regular artifact of 8 MiB or less.');
  const bytes = readFileSync(path);
  if (digest(bytes) !== hash) throw new Error('Artifact SHA-256 does not match.');
  return bytes;
}

export function findingErrors(record, registry, options) {
  const errors = schemaErrors(record, findingSchema);
  return errors.length ? errors : findingConsistencyErrors(record, registry, options);
}

function findingConsistencyErrors(record, registry, {
  checkArtifacts = true, checkHistory = true, verifyArtifact = hash => artifactBytes(registry.root, hash),
} = {}) {
  const errors = [];
  uniqueBy(record.sources, 'id', 'source ID', errors);
  uniqueBy(record.assertions, 'id', 'assertion ID', errors);
  uniqueBy(record.contributors, 'id', 'contributor ID', errors);
  uniqueBy(record.artifacts, 'name', 'artifact name', errors);
  if (record.contributors.every(contributor => contributor.kind === 'agent')) errors.push('Name a responsible human or organization.');
  if (record.version === 1 && ['Revised', 'Superseded', 'Withdrawn'].includes(record.state)) errors.push('This state requires an earlier published version.');
  for (const point of record.figure?.measurements ?? []) {
    if (point.lower > point.value || point.value > point.upper) errors.push(`Interval must contain the estimate for ${point.label}.`);
  }
  for (const source of record.sources) {
    const reference = registry.sourceVersions?.get(`${source.id}@${source.version}`);
    if (reference && !canonicalEqual(reference, source)) errors.push(`Source ${source.id} v${source.version} has conflicting metadata. Use the existing manifest, assign a new version for a different release, or give an unrelated source its own ID.`);
  }
  if (checkArtifacts) {
    for (const artifact of record.artifacts) {
      try { verifyArtifact(artifact.sha256); }
      catch (error) { errors.push(`${artifact.name}: ${error.code === 'ENOENT' ? 'missing artifact' : error.message}`); }
    }
  }
  if (checkHistory && record.version > 1) {
    const previous = registry.versions.get(record.id)?.get(record.version - 1);
    if (!previous) errors.push('Missing the preceding finding version.');
    else if (!publishedStates.has(previous.state)) errors.push('Previous version was not published.');
    else if (new Date(record.createdAt) <= new Date(previous.createdAt)) errors.push('Revision must have a later timestamp.');
    else {
      if (record.synthetic !== previous.synthetic) errors.push('Synthetic status must stay consistent across versions.');
      if (publishedStates.has(record.state) && record.state === 'Published') errors.push('Use Revised, Withdrawn or Superseded for a subsequent published version.');
    }
  }
  for (const link of record.relationships ?? []) {
    const target = registry.versions.get(link.findingId)?.get(link.version);
    if (!target || !publishedStates.has(target.state) || !target.assertions.some(item => item.id === link.assertionId)) {
      errors.push(`Link target ${link.findingId} v${link.version} / ${link.assertionId} is missing.`);
    } else if (new Date(target.createdAt) >= new Date(record.createdAt)) errors.push('Follow-up targets must predate the new record.');
    if (link.findingId === record.id) errors.push('Use version history for revisions of the same finding.');
  }
  return errors;
}

function canonicalEqual(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object' || Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && canonicalEqual(left[key], right[key]));
}

export function assessmentErrors(event, registry) {
  const errors = schemaErrors(event, assessmentSchema);
  if (errors.length) return errors;
  const record = registry.versions.get(event.findingId)?.get(event.version);
  if (!record || !publishedStates.has(record.state)) return ['Assessment must reference a published finding version.'];
  if (!record.assertions.some(assertion => assertion.id === event.assertionId)) errors.push('Assessment must reference an assertion in the specified version.');
  const participants = [...registry.versions.get(event.findingId).values()]
    .filter(version => version.version <= event.version)
    .flatMap(version => version.contributors);
  const assessorName = event.assessor.name.trim().toLowerCase();
  if (participants.some(contributor => contributor.id === event.assessor.id || contributor.name.trim().toLowerCase() === assessorName)) errors.push('A contributor cannot issue an independent assessment of their own finding.');
  if (new Date(event.assessedAt) < new Date(record.createdAt)) errors.push('Assessment must follow the version it examines.');
  if (record.synthetic !== event.synthetic) errors.push('Assessment synthetic status must match the examined record.');
  if (['Reproduced', 'Failed', 'Not attempted'].includes(event.state) && event.dimension !== 'Computational reproduction') errors.push('Execution states belong to Computational reproduction.');
  const recordedEvidence = new Set(record.artifacts.map(item => item.sha256));
  for (const hash of event.evidenceHashes) if (!recordedEvidence.has(hash)) errors.push(`Receipt ${hash} is absent from the version reviewed.`);
  return errors;
}

function jsonEntries(path, pattern, directory = false) {
  return readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).map(entry => {
    if (!pattern.test(entry.name) || (directory ? !entry.isDirectory() : !entry.isFile())) {
      throw new Error(`Unexpected registry entry ${join(path, entry.name)}.`);
    }
    return entry.name;
  });
}

const manifestId = /^[a-z0-9][a-z0-9-]{1,63}$/;
const metadataName = /^[a-z0-9][a-z0-9-]{1,63}\.json$/;

export function loadRegistry(root = defaultRoot) {
  const registry = { root, versions: new Map(), current: new Map(), assessments: [], sourceVersions: new Map() };
  if (!statSync(root).isDirectory()) throw new Error('Expected a registry directory.');
  const directories = new Set();
  for (const name of ['findings', 'artifacts', 'assessments']) {
    const entry = lstatSync(join(root, name), { throwIfNoEntry: false });
    if (!entry) continue;
    if (!entry.isDirectory()) throw new Error(`Invalid registry directory ${name}.`);
    directories.add(name);
  }
  const findings = join(root, 'findings');
  const findingIds = directories.has('findings') ? jsonEntries(findings, manifestId, true) : [];
  for (const id of findingIds) {
    const folder = join(findings, id);
    const versions = new Map();
    for (const file of jsonEntries(folder, /^v[1-9]\d{0,3}\.json$/)) {
      const record = readJSON(join(folder, file));
      if (record?.id !== id || file !== `v${record?.version}.json`) throw new Error(`Record identity does not match ${id}/${file}.`);
      const structuralErrors = schemaErrors(record, findingSchema);
      if (structuralErrors.length) throw new Error(`${id}/${file}: ${structuralErrors.join(' ')}`);
      versions.set(record.version, record);
    }
    if (!versions.size) throw new Error(`Empty finding ${id}.`);
    registry.versions.set(id, versions);
  }
  const verifiedHashes = new Set();
  function verifyArtifact(hash) {
    if (verifiedHashes.has(hash)) return;
    artifactBytes(root, hash);
    verifiedHashes.add(hash);
  }
  for (const [id, versions] of registry.versions) {
    for (const record of versions.values()) {
      if (!publishedStates.has(record.state)) throw new Error(`${id} v${record.version}: only publication records belong in the tracked registry.`);
      const errors = findingConsistencyErrors(record, registry, { verifyArtifact });
      if (errors.length) throw new Error(`${id} v${record.version}: ${errors.join(' ')}`);
      for (const source of record.sources) registry.sourceVersions.set(`${source.id}@${source.version}`, source);
    }
    registry.current.set(id, versions.get(Math.max(...versions.keys())));
  }
  const assessmentPath = join(root, 'assessments');
  const assessmentFiles = directories.has('assessments') ? jsonEntries(assessmentPath, metadataName) : [];
  for (const file of assessmentFiles) {
    const event = readJSON(join(assessmentPath, file));
    if (file !== `${event?.id}.json`) throw new Error(`Assessment identity does not match ${file}.`);
    const errors = assessmentErrors(event, registry);
    if (errors.length) throw new Error(`${file}: ${errors.join(' ')}`);
    registry.assessments.push(event);
  }
  registry.assessments.sort((a, b) => new Date(b.assessedAt) - new Date(a.assessedAt) || a.id.localeCompare(b.id));
  registry.assessmentsByVersion = new Map();
  for (const event of registry.assessments) {
    appendToGroup(registry.assessmentsByVersion, versionKey(event.findingId, event.version), event);
  }
  return registry;
}

export function relatedRecords(candidate, registry) {
  const canonical = value => String(value ?? '').trim().toLowerCase();
  const known = value => value && !['unknown','n/a','not applicable'].includes(canonical(value));
  // Accessions are assigned by repositories. Study identifiers and DOIs describe the underlying evidence.
  const identifiersOf = source => [
    { key: ['accession', canonical(source.repository), canonical(source.accession)], value: source.accession },
    { key: ['study', canonical(source.studyId)], value: source.studyId },
    { key: ['doi', canonical(source.doi).replace(/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)/, '')], value: source.doi },
  ].filter(item => known(item.value));
  const identifiers = new Set((candidate.sources ?? []).flatMap(identifiersOf).map(item => JSON.stringify(item.key)));
  return [...registry.current.values()].filter(item => item.id !== candidate.id && !['Withdrawn', 'Superseded'].includes(item.state)).flatMap(item => {
    const bases = new Set();
    if (canonical(item.title) === canonical(candidate.title)) bases.add('Exact title');
    for (const source of item.sources) {
      for (const { key, value } of identifiersOf(source)) {
        if (identifiers.has(JSON.stringify(key))) bases.add(`Source match ${value}`);
      }
    }
    return bases.size ? [{ id: item.id, title: item.title, matches: [...bases] }] : [];
  });
}

const versionKey = (id, version) => `${id}@${version}`;

function appendToGroup(groups, key, item) {
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(item);
}

function indexFollowups(registry) {
  const followups = new Map();
  for (const [id, versions] of registry.versions) {
    const current = registry.current.get(id);
    if (['Withdrawn', 'Superseded'].includes(current.state)) continue;
    const seen = new Set();
    for (const item of [...versions.values()].sort((a, b) => b.version - a.version)) {
      for (const link of item.relationships ?? []) {
        const target = versionKey(link.findingId, link.version);
        const key = `${target}/${link.type}/${link.assertionId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        appendToGroup(followups, target, { ...link, findingId: id, version: item.version, title: item.title, synthetic: item.synthetic, archived: item.version !== current.version });
      }
    }
  }
  return followups;
}

function followupsFor(record, registry) {
  registry.followupsByVersion ??= indexFollowups(registry);
  return registry.followupsByVersion.get(versionKey(record.id, record.version)) ?? [];
}

export function findingView(record, registry, followups = followupsFor(record, registry)) {
  const assessments = registry.assessmentsByVersion.get(versionKey(record.id, record.version)) ?? [];
  const followupCount = new Set(followups.map(link => link.findingId)).size;
  return { ...record, assessments, followupCount };
}

export function findingDetail(record, registry) {
  const followups = followupsFor(record, registry);
  return {
    ...findingView(record, registry, followups),
    versions: [...registry.versions.get(record.id).values()].sort((a, b) => b.version - a.version).map(({ version, state, createdAt, revisionNote }) => ({ version, state, createdAt, revisionNote })),
    followups,
    related: relatedRecords(record, registry),
  };
}

export function filterFindings(records, query) {
  const q = (query.get('q') ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const facet = (name, value) => !query.get(name) || query.get(name) === value;
  const view = query.get('view');
  return records.filter(item => {
    if (!facet('cancer', item.cancer) || !facet('modality', item.modality) || !facet('type', item.type)) return false;
    if (query.get('source') && !item.sources.some(source => source.id === query.get('source'))) return false;
    if (query.get('target') && !item.targets?.includes(query.get('target'))) return false;
    const dimension = query.get('dimension');
    const assessment = query.get('assessment');
    const matchesEvidence = item.assessments.some(event => facet('dimension', event.dimension) && facet('assessment', event.state));
    const hasGap = assessment === 'Not assessed' && (dimension ? [dimension] : dimensions).some(key => !item.assessments.some(event => event.dimension === key));
    if ((dimension || assessment) && !matchesEvidence && !hasGap) return false;
    if (view === 'reviewed' && !item.assessments.some(event => ['Supported', 'Mixed', 'Challenged', 'Reproduced', 'Failed'].includes(event.state))) return false;
    if (view === 'replication' && !item.replicationRequested) return false;
    if (view === 'followups' && !item.relationships?.length) return false;
    if (view === 'contradictions' && item.type !== 'Contradiction') return false;
    if (view === 'nulls' && item.type !== 'Null result') return false;
    const searchable = [item.id, item.title, item.claim, item.context, item.cancer, item.modality, item.type, ...(item.targets ?? []), ...item.contributors.map(author => author.name), ...item.sources.flatMap(source => [source.title, source.repository, source.accession, source.studyId])].join(' ').toLowerCase();
    return q.every(term => searchable.includes(term));
  }).sort((a, b) => {
    const newest = new Date(b.createdAt) - new Date(a.createdAt) || a.id.localeCompare(b.id);
    if (query.get('sort') === 'newest') return newest;
    if (query.get('sort') === 'followups') return b.followupCount - a.followupCount || newest;
    // Findings with accessible outputs and linked follow-up work are easy to inspect.
    return Number(b.artifacts.length > 0) - Number(a.artifacts.length > 0) || b.followupCount - a.followupCount || newest;
  });
}
