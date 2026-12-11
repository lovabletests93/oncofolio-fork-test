import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { artifactBytes, assessmentErrors, defaultRoot, digest, findingErrors, loadRegistry, maxArtifactBytes, readJSON, relatedRecords } from '../lib/registry.mjs';

const [command, argument, ...extra] = process.argv.slice(2);
const registryPath = process.env.ONCOFOLIO_REGISTRY ?? process.env.CANCERDEX_REGISTRY;
const root = registryPath ? resolve(registryPath) : defaultRoot;
const isReviewer = (process.env.ONCOFOLIO_REVIEWER ?? process.env.CANCERDEX_REVIEWER) === '1';
const writeCommands = new Set(['artifact', 'add', 'assess']);

async function acquireWriteLock() {
  const lock = join(root, '.write-lock');
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try { mkdirSync(lock); return lock; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    await delay(20 + Math.floor(Math.random() * 30));
  }
  throw new Error('Another registry write is in progress. Retry after it completes.');
}

function addFile(destination, bytes) {
  const directory = dirname(destination);
  const staging = join(root, `.staging-${randomUUID()}`);
  mkdirSync(staging);
  const temporary = join(staging, basename(destination));
  try {
    writeFileSync(temporary, bytes, { flag: 'wx' });
    if (!existsSync(directory)) {
      mkdirSync(dirname(directory), { recursive: true });
      try { renameSync(staging, directory); return; }
      catch (error) { if (!['EEXIST','ENOTEMPTY'].includes(error.code)) throw error; }
    }
    linkSync(temporary, destination);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
    if (existsSync(staging)) rmdirSync(staging);
  }
}

function appendOnly(base) {
  if (!/^[a-f0-9]{40,64}$/.test(base)) throw new Error('Expected the base commit hash.');
  const result = execFileSync('git', ['diff', '--name-status', '--no-renames', '-z', base, '--', 'registry'], { encoding: 'utf8' }).split('\0');
  const addedArtifacts = new Set();
  for (let i = 0; i + 1 < result.length; i += 2) {
    const [status, path] = result.slice(i, i + 2);
    if (status !== 'A') throw new Error(`${path}: existing registry objects are immutable. Append a version or event.`);
    const newArtifact = path.match(/^registry\/artifacts\/([a-f0-9]{64})$/);
    const newFinding = /^registry\/findings\/[a-z0-9][a-z0-9-]{1,63}\/v[1-9]\d{0,3}\.json$/.test(path);
    const newAssessment = /^registry\/assessments\/[a-z0-9][a-z0-9-]{1,63}\.json$/.test(path);
    if (!newArtifact && !newFinding && !newAssessment) throw new Error(`Unexpected registry entry ${path}.`);
    if (newArtifact) addedArtifacts.add(newArtifact[1]);
    if (newAssessment && !isReviewer) throw new Error('Assessment events require a maintainer-only review change.');
  }
  const unstaged = execFileSync('git', ['diff', '--name-only', '-z', '--', 'registry'], { encoding: 'utf8' });
  if (unstaged) throw new Error('Stage or commit unstaged registry changes before comparing against a base commit.');
  return addedArtifacts;
}

function checkGitSnapshot(registry, references) {
  const gitPaths = new Set(execFileSync('git', ['ls-files', '-z', '--', 'registry'], { encoding: 'utf8' }).split('\0'));
  const validatedPaths = [
    ...[...registry.versions.values()].flatMap(versions => [...versions.values()].map(finding => `registry/findings/${finding.id}/v${finding.version}.json`)),
    ...registry.assessments.map(event => `registry/assessments/${event.id}.json`),
    ...[...references].map(hash => `registry/artifacts/${hash}`),
  ];
  const missingPaths = validatedPaths.filter(path => !gitPaths.has(path));
  if (missingPaths.length) throw new Error(`Stage or commit registry files missing from the Git snapshot:\n${missingPaths.join('\n')}`);
}

let writeLock;
try {
  if (extra.length) throw new Error('Expected one file or base commit.');
  if (argument && writeCommands.has(command)) writeLock = await acquireWriteLock();
  const added = command === 'check' && argument ? appendOnly(argument) : new Set();
  const registry = loadRegistry(root);
  if (command === 'check') {
    const references = new Set([...registry.versions.values()].flatMap(versions => [...versions.values()].flatMap(record => record.artifacts.map(item => item.sha256))));
    if (argument) checkGitSnapshot(registry, references);
    for (const hash of added) if (!references.has(hash)) throw new Error(`Unreferenced artifact ${hash}.`);
    console.log(`${registry.current.size} findings, ${registry.assessments.length} assessment events, ${references.size} SHA-256 receipts checked.`);
  } else if (command === 'artifact' && argument) {
    const file = lstatSync(argument);
    if (!file.isFile() || file.size > maxArtifactBytes) throw new Error('Expected a regular file of 8 MiB or less.');
    const bytes = readFileSync(argument);
    const hash = digest(bytes);
    const destination = join(root, 'artifacts', hash);
    try { if (!existsSync(destination)) addFile(destination, bytes); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    artifactBytes(root, hash);
    console.log(hash);
  } else if (['validate', 'add', 'assess'].includes(command) && argument) {
    const record = readJSON(argument);
    const errors = command === 'assess' ? assessmentErrors(record, registry) : findingErrors(record, registry);
    if (errors.length) throw new Error(errors.join('\n'));
    if (command === 'assess') {
      if (!isReviewer) throw new Error('Assessment events are recorded by a registry maintainer.');
      const file = join(root, 'assessments', `${record.id}.json`);
      addFile(file, JSON.stringify(record, null, 2) + '\n');
      console.log(`Appended ${file}`);
    } else {
      if (registry.versions.get(record.id)?.has(record.version)) throw new Error('This finding version already exists.');
      for (const related of relatedRecords(record, registry)) console.log(`Related: ${related.id} (${related.matches.join(', ')})`);
      if (command === 'validate') console.log('Valid finding bundle.');
      else {
        if (!['Published', 'Revised', 'Withdrawn', 'Superseded'].includes(record.state)) throw new Error('Use a publication state to add the record to the registry.');
        const file = join(root, 'findings', record.id, `v${record.version}.json`);
        addFile(file, JSON.stringify(record, null, 2) + '\n');
        console.log(`Appended ${file}`);
      }
    }
  } else {
    throw new Error('Usage: node scripts/registry.mjs check [base-commit] | validate FILE | add FILE | artifact FILE | assess FILE');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (writeLock) rmdirSync(writeLock);
}
