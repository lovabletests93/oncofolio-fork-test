import { strict as assert } from 'node:assert';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createApp } from '../server.mjs';
import { figureMode, measurementAxis } from '../public/figures.js';
import { artifactBytes, assessmentErrors, digest, findingErrors, loadRegistry, readJSON } from '../lib/registry.mjs';

const margin = 'cdx-001-margin-niches';
const example = 'cdx-006-organoid-notes';
const fixtures = fileURLToPath(new URL('./fixtures/registry/', import.meta.url));

const seedIds = [
  margin, 'cdx-002-lung-expression', 'cdx-003-scanner-shift', 'cdx-004-ovarian-protein', 'cdx-005-melanoma-states', example,
  'cdx-007-margin-boundary', 'cdx-008-endpoint-audit', 'cdx-009-lung-stratified', 'cdx-010-site-labels', 'cdx-011-glioma-cohort',
  'cdx-012-ovarian-replay', 'cdx-013-margin-replay', 'cdx-014-state-donors', 'cdx-015-followup-censoring', 'cdx-016-assay-comparison',
  'cdx-017-tile-density', 'cdx-018-organoid-blinding',
];
const seedAssessments = ['lung-v1-review','margin-v1-method','margin-v1-provenance','margin-v1-replay','margin-v2-provenance'];

// Pin scenario tests to the synthetic pilot versions. A new registry submission can have any valid evidence format.
function temporaryRegistry(t) {
  const directory = mkdtempSync(join(tmpdir(), 'oncofolio-test-'));
  t.after(() => rmSync(directory, { recursive:true, force:true }));
  const root = join(directory, 'registry');
  function copy(relative) {
    const destination = join(root, relative);
    mkdirSync(dirname(destination), { recursive:true });
    cpSync(join(fixtures, relative), destination);
  }
  const hashes = new Set();
  for (const relative of [...seedIds.map(id=>`findings/${id}/v1.json`), `findings/${margin}/v2.json`]) {
    copy(relative);
    for (const artifact of readJSON(join(root, relative)).artifacts) hashes.add(artifact.sha256);
  }
  for (const hash of hashes) copy(`artifacts/${hash}`);
  for (const id of seedAssessments) copy(`assessments/${id}.json`);
  return { directory, root };
}

const cliPath = fileURLToPath(new URL('../scripts/registry.mjs', import.meta.url));
const runFile = promisify(execFile);

function cliOptions(root, reviewer = '0', cwd) {
  return { cwd, encoding:'utf8', env:{...process.env,ONCOFOLIO_REGISTRY:root,ONCOFOLIO_REVIEWER:reviewer}, stdio:['ignore','pipe','pipe'] };
}

function cli(root, args, reviewer = '0', cwd) {
  return execFileSync(process.execPath, [cliPath, ...args], cliOptions(root,reviewer,cwd));
}

async function start(t, root) {
  const app = createApp({ root });
  app.listen(0,'127.0.0.1');
  await once(app,'listening');
  t.after(() => new Promise(resolve=>app.close(resolve)));
  const address = `http://127.0.0.1:${app.address().port}`;
  return (path,options) => fetch(new URL(path,address),options);
}

const validate = (request, record, route='/v1/validate') => request(route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(record)});

function writeRecord(directory, record) {
  const file = join(directory, `${record.id}-v${record.version}.json`);
  writeFileSync(file, JSON.stringify(record));
  return file;
}

test('publishes an unfamiliar source, then links a review, challenge and correction', async t => {
  const { directory, root } = temporaryRegistry(t);
  const request = await start(t, root);
  const fixture = loadRegistry(root).current.get(example);
  const record = {
    ...fixture, id:'unknown-archive-example', title:'Unknown archive example', state:'Published', createdAt:'2026-12-12T10:00:00Z',
    sources:[{...fixture.sources[0],id:'unregistered-notes',repository:'Unregistered Notes',studyId:'UNREGISTERED-01',accession:'UNREGISTERED-01'}],
  };
  const response = await validate(request, record);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).valid,true);
  assert.equal((await request(`/v1/findings/${record.id}`)).status,404);
  const file = writeRecord(directory,record);
  assert.match(cli(root,['validate',file]),/Valid finding bundle/);
  cli(root,['add',file]);
  assert.throws(()=>cli(root,['add',file]),/already exists/);
  const published = await (await request(`/v1/findings/${record.id}`)).json();
  assert.equal(published.state,'Published');
  assert.equal(published.origin,'Exploratory');
  assert.equal(published.sources[0].repository,'Unregistered Notes');
  assert.equal(published.assessments.length,0);
  const event = {
    ...loadRegistry(root).assessments[0], id:'unknown-archive-method', findingId:record.id, version:1, assertionId:'main-claim',
    dimension:'Methodological review', state:'Challenged', assessedAt:'2026-12-13T10:00:00Z', evidenceHashes:[record.artifacts[0].sha256],
  };
  const eventFile = writeRecord(directory,event);
  assert.equal((await validate(request,event,'/v1/validate-assessment')).status,200);
  assert.throws(()=>cli(root,['assess',eventFile]),/registry maintainer/);
  cli(root,['assess',eventFile],'1');
  const followup = {
    ...fixture, id:'unknown-archive-challenge',title:'Follow-up challenge',type:'Contradiction',origin:'Extension',state:'Published',createdAt:'2026-12-14T10:00:00Z',
    relationships:[{findingId:record.id,version:1,assertionId:'main-claim',type:'challenges',note:'Tests the effect of alternate labels.'}],
  };
  cli(root,['add',writeRecord(directory,followup)]);
  const revised = { ...record, version:2, state:'Revised', createdAt:'2026-12-15T10:00:00Z', revisionNote:'Adds a label sensitivity caveat.' };
  cli(root,['add',writeRecord(directory,revised)]);
  const latest = await (await request(`/v1/findings/${record.id}`)).json();
  const earlier = await (await request(`/v1/findings/${record.id}/versions/1`)).json();
  assert.equal(latest.version,2);
  assert.equal(latest.assessments.length,0);
  assert.equal(earlier.assessments[0].id,event.id);
  assert.equal(earlier.followups[0].findingId,followup.id);
  assert.equal(earlier.followups[0].assertionId,'main-claim');
});

test('conditional requirements, shared provenance and review independence', t => {
  const registry = loadRegistry(temporaryRegistry(t).root);
  const record = registry.current.get(margin);
  assert.equal(record.sources[0].studyId,record.sources[1].studyId);
  assert.equal(findingErrors(registry.current.get(example),registry).length,0);
  assert.match(findingErrors({...record,artifacts:[]},registry).join(' '),/missing required entry/);
  assert.match(findingErrors({...record,predictionClaim:true},registry).join(' '),/evaluation/);
  const event = registry.assessments.find(item=>item.findingId===margin);
  assert.match(assessmentErrors({...event,assessor:record.contributors[0]},registry).join(' '),/own finding/);
  assert.match(assessmentErrors({...event,assertionId:'absent-assertion'},registry).join(' '),/assertion/);
});

test('read routes filter the registry and serve retained evidence as an inert attachment', async t => {
  const request = await start(t,temporaryRegistry(t).root);
  assert.equal((await request('/')).status,200);
  assert.equal((await request(`/review/${margin}/v1`)).status,200);
  assert.match(await (await request('/submit.txt')).text(), /SHA-256/);
  const hits = await (await request('/v1/findings?q=EPCAM&modality=Transcriptomics')).json();
  assert.ok(hits.findings.length > 0);
  assert.ok(hits.findings.every(record=>record.targets.includes('EPCAM')));
  const nulls = await (await request('/v1/findings?view=nulls')).json();
  assert.ok(nulls.findings.every(record=>record.type==='Null result'));
  const schemas = await (await request('/v1/schemas')).json();
  assert.equal(schemas.profiles['platform-replay-v1'].status,'unavailable');
  const record = await (await request(`/v1/findings/${margin}`)).json();
  const artifact = record.artifacts[0];
  const download = await request(`/artifacts/${artifact.sha256}`);
  assert.equal(download.headers.get('content-type'),'application/octet-stream');
  assert.equal(download.headers.get('x-content-type-options'),'nosniff');
  assert.match(download.headers.get('content-disposition'),/^attachment;/);
  assert.equal(digest(Buffer.from(await download.arrayBuffer())),artifact.sha256);
  assert.equal((await validate(request,{ id:'bad-bundle', scripts:'unrecognized field' })).status,422);
  assert.equal((await request('/v1/findings',{method:'POST'})).status,405);
});

test('integrity check detects changed artifact bytes', t => {
  const { root } = temporaryRegistry(t);
  const record=loadRegistry(root).current.get(margin);
  writeFileSync(join(root,'artifacts',record.artifacts[0].sha256),'modified artifact');
  assert.throws(()=>loadRegistry(root),/SHA-256 does not match/);
});

test('preserves a review when its author contributes to a later revision', async t => {
  const { directory, root } = temporaryRegistry(t);
  const request = await start(t, root);
  const registry = loadRegistry(root);
  const current = registry.current.get(margin);
  const prior = registry.assessments.find(item => item.findingId === margin && item.version === 2);
  const revision = { ...current, version: 3, state:'Revised', revisionNote:'Adds a new contributor for the revision.', createdAt:'2026-12-12T10:00:00Z', contributors:[...current.contributors, prior.assessor] };
  cli(root, ['add', writeRecord(directory, revision)]);
  const archived = await request(`/v1/findings/${margin}/versions/2`);
  assert.equal(archived.status, 200);
  assert.ok((await archived.json()).assessments.some(event => event.id === prior.id));
  const reopened = loadRegistry(root);
  assert.match(assessmentErrors({ ...prior, version:3, assessedAt:'2026-12-13T10:00:00Z' }, reopened).join(' '), /own finding/);
});

test('retains the old backlink after the follow-up revises its target version', async t => {
  const { directory, root } = temporaryRegistry(t);
  const request = await start(t, root);
  const registry = loadRegistry(root);
  const original = registry.current.get('cdx-007-margin-boundary');
  const revised = { ...original, version:2, state:'Revised', revisionNote:'Applies the comparison to the revised claim.', createdAt:'2026-12-12T10:00:00Z', relationships:original.relationships.map(link=>({ ...link, version:2 })) };
  cli(root,['add',writeRecord(directory,revised)]);
  const originalParent = await (await request(`/v1/findings/${margin}/versions/1`)).json();
  const revisedParent = await (await request(`/v1/findings/${margin}/versions/2`)).json();
  assert.ok(originalParent.followups.some(link=>link.findingId===original.id && link.version===1));
  assert.ok(revisedParent.followups.some(link=>link.findingId===original.id && link.version===2));
});

test('serves shared receipts under each record’s declared filename', async t => {
  const request = await start(t, temporaryRegistry(t).root);
  const record = await (await request('/v1/findings/cdx-013-margin-replay')).json();
  const original = await (await request(`/v1/findings/${margin}`)).json();
  const artifact = record.artifacts.find(item => item.role === 'output');
  const shared = original.artifacts.find(item => item.sha256 === artifact.sha256);
  assert.ok(shared);
  assert.notEqual(shared.name, artifact.name);
  const response = await request(`/artifacts/${artifact.sha256}?filename=${encodeURIComponent(artifact.name)}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-disposition'),`attachment; filename="${artifact.name}"`);
  assert.equal(digest(Buffer.from(await response.arrayBuffer())),artifact.sha256);
});

test('withdraws an artifact from the active registry and preserves its version history', async t => {
  const { directory, root } = temporaryRegistry(t);
  const request = await start(t, root);
  const registry = loadRegistry(root);
  const original = registry.current.get(example);
  const receipt = original.artifacts[0].sha256;
  assert.equal((await request(`/artifacts/${receipt}`)).status,200);
  const withdrawn = { ...original, version:2, state:'Withdrawn', revisionNote:'Withdraws the fixture artifact.', createdAt:'2026-12-12T10:00:00Z' };
  cli(root, ['add', writeRecord(directory,withdrawn)]);
  const listing = await (await request('/v1/findings')).json();
  assert.ok(!listing.findings.some(item=>item.id===example));
  const current = await (await request(`/v1/findings/${example}`)).json();
  assert.deepEqual(current.versions.map(v=>v.state), ['Withdrawn','Published']);
  assert.equal((await request(`/artifacts/${receipt}`)).status,404);
  const activities = await (await request('/v1/activity')).json();
  assert.ok(activities.events.some(event=>event.id===example && event.state==='Withdrawn'));
});

test('checks Git additions, immutable records, unreferenced files and the reviewer gate', t => {
  const { directory, root } = temporaryRegistry(t);
  const git = (...args) => execFileSync('git',args,{cwd:directory,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git('init','-q');
  git('add','registry');
  git('-c','user.name=Oncofolio Test','-c','user.email=oncofolio-test@example.invalid','commit','-qm','Baseline registry');
  const base = git('rev-parse','HEAD');
  const check = () => cli(root,['check',base],'0',directory);
  assert.match(check(),/receipts checked/);
  const actual = join(directory,'attachment.txt');
  writeFileSync(actual,'Attachment for Git checks.\n');
  const hash = cli(root,['artifact',actual]).trim();
  assert.equal(cli(root,['artifact',actual]).trim(),hash);
  git('add',`registry/artifacts/${hash}`);
  assert.throws(check,/Unreferenced artifact/);
  git('restore','--staged',`registry/artifacts/${hash}`);
  writeFileSync(join(root,'artifacts','unregistered-filename.txt'),'Expected SHA-256 naming.\n');
  git('add','registry/artifacts/unregistered-filename.txt');
  assert.throws(check,/Unexpected registry entry/);
  git('restore','--staged','registry/artifacts/unregistered-filename.txt');
  rmSync(join(root,'artifacts','unregistered-filename.txt'));
  const registry = loadRegistry(root);
  const original = registry.current.get(example);
  const newRecord = { ...original, id:'append-only-example', title:'Append-only branch example', artifacts:[{...original.artifacts[0],name:'attachment.txt',sha256:hash}] };
  cli(root,['add',writeRecord(directory,newRecord)]);
  git('add','registry');
  assert.match(check(),/receipts checked/);
  const assessment = { ...registry.assessments[0],id:'maintainer-gate-test' };
  cli(root,['assess',writeRecord(directory,assessment)],'1');
  git('add','registry/assessments/maintainer-gate-test.json');
  assert.throws(check,/maintainer-only/);
  assert.match(cli(root,['check',base],'1',directory),/receipts checked/);
  writeFileSync(join(root, 'findings', example, 'v1.json'), JSON.stringify({...original,title:'Modified version'}));
  assert.throws(()=>cli(root,['check',base],'1',directory),/immutable/);
});

test('reports expected results for every supported search facet and sort', async t => {
  const request = await start(t, temporaryRegistry(t).root);
  const index = await (await request('/v1/findings')).json();
  const searches = [
    ['q=epcam+lung', item => item.targets?.includes('EPCAM')],
    ['cancer=Colorectal+cancer&modality=Spatial', item => item.cancer === 'Colorectal cancer' && item.modality === 'Spatial'],
    ['source=margin-atlas-mirror', item => item.sources.some(source=>source.id==='margin-atlas-mirror')],
    ['target=CD8A', item => item.targets?.includes('CD8A')],
    ['type=Dataset+audit', item => item.type === 'Dataset audit'],
    ['view=replication', item => item.replicationRequested],
    ['view=followups', item => item.relationships?.length],
    ['view=contradictions', item => item.type === 'Contradiction'],
    ['view=nulls', item => item.type === 'Null result'],
    ['dimension=Methodological+review&assessment=Mixed', item=>item.assessments.some(event=>event.state==='Mixed' && event.dimension==='Methodological review')],
    ['dimension=Independent+evidence&assessment=Not+assessed', item=>!item.assessments.some(event=>event.dimension==='Independent evidence')],
  ];
  for (const [query,matches] of searches) {
    const result = await (await request(`/v1/findings?${query}`)).json();
    const expected = index.findings.filter(matches).map(item=>item.id);
    assert.ok(expected.length,query);
    assert.deepEqual(result.findings.map(item=>item.id),expected,query);
  }
  for (const [sort,order] of [['newest', (a,b)=>a.createdAt >= b.createdAt],['followups',(a,b)=>a.followupCount>=b.followupCount]]) {
    const result = await (await request(`/v1/findings?sort=${sort}`)).json();
    assert.ok(result.findings.every((item,i,items)=>i===0 || order(items[i-1],item)));
  }
  assert.equal((await (await request('/v1/findings?q=absentsearchterm')).json()).findings.length,0);
  assert.equal(Object.values(index.countsByModality).reduce((a,b)=>a+b,0),index.total);
});

test('responds coherently to missing routes, invalid JSON, wrong media types and oversized bundles', async t => {
  const request = await start(t, temporaryRegistry(t).root);
  const pages = ['/','/sources','/contributors','/about','/activity','/submit','/findings/cdx-001-margin-niches/v1'];
  for (const route of pages) {
    const [get, head] = await Promise.all([request(route),request(route,{method:'HEAD'})]);
    assert.equal(get.status,200,route);
    assert.match(get.headers.get('content-type'),/^text\/html/,route);
    assert.equal(await head.text(),'',route);
    assert.equal(head.headers.get('content-length'),get.headers.get('content-length'),route);
  }
  for (const route of ['/v1/directory','/v1/activity','/v1/schemas/finding.json','/v1/schemas/assessment.json']) {
    const response = await request(route);
    assert.equal(response.status,200,route);
    assert.ok(await response.json(),route);
  }
  for (const route of ['/not-here','/v1/findings/unregistered-finding','/v1/findings/cdx-001-margin-niches/versions/9999',`/artifacts/${'0'.repeat(64)}`]) {
    assert.equal((await request(route)).status,404,route);
  }
  const post = (body, contentType) => request('/v1/validate',{method:'POST',headers:{'Content-Type':contentType},body});
  assert.equal((await post('{}','text/plain')).status,415);
  assert.equal((await post('{','application/json')).status,400);
  assert.equal((await post(JSON.stringify({title:'x'.repeat(300_000)}),'application/json')).status,413);
  assert.equal((await post('null','application/json')).status,422);
});

test('independently recalculates every seed estimate and confidence interval from its input', t => {
  const registry = loadRegistry(temporaryRegistry(t).root);
  const readCSV = (record, role) => artifactBytes(registry.root,record.artifacts.find(item=>item.role===role).sha256).toString('utf8').trim().split('\n').slice(1).map(row=>row.split(','));
  let tracked = 0;
  for (const versions of registry.versions.values()) {
    for (const record of versions.values()) {
      if (!record.computed) continue;
      const input = readCSV(record,'input');
      const values = readCSV(record,'output');
      for (const [group,estimate,lower,upper] of values) {
        const sample = input.filter(([label])=>label===group).map(([, , contrast])=>Number(contrast));
        assert.equal(sample.length,5);
        const mean = sample.reduce((sum,x)=>sum+x,0)/sample.length;
        const variance = sample.reduce((sum,x)=>sum+(x-mean)**2,0)/(sample.length-1);
        const halfWidth = 2.776 * Math.sqrt(variance/sample.length);
        for (const [observed, expected] of [[estimate,mean],[lower,mean-halfWidth],[upper,mean+halfWidth]]) {
          assert.ok(Math.abs(Number(observed)-expected)<0.000501,`${record.id} ${group} ${observed} vs ${expected}`);
        }
        assert.deepEqual(record.figure.measurements.find(item=>item.label===group), {label:group,value:Number(estimate),lower:Number(lower),upper:Number(upper)});
        tracked++;
      }
    }
  }
  assert.ok(tracked >= 30,`Verified ${tracked} intervals`);
});

test('serializes competing writes that declare different metadata for the same source version', async t => {
  const { directory, root } = temporaryRegistry(t);
  const fixture = loadRegistry(root).current.get(example);
  const source = { ...fixture.sources[0],id:'concurrent-source',accession:'CONC-001',studyId:'CONC-001' };
  const first = { ...fixture, id:'concurrent-finding-a', sources:[{...source,title:'First source title'}] };
  const second = { ...fixture, id:'concurrent-finding-b', sources:[{...source,title:'Second source title'}] };
  const additions = await Promise.allSettled([first,second].map(record=>runFile(process.execPath,[cliPath,'add',writeRecord(directory,record)],cliOptions(root))));
  assert.equal(additions.filter(result=>result.status==='fulfilled').length,1);
  assert.match(additions.find(result=>result.status==='rejected').reason.stderr,/conflicting metadata|registry write is in progress/);
  const registry = loadRegistry(root);
  assert.equal(registry.current.size,seedIds.length+1);
  const retry = additions[0].status === 'rejected' ? first : second;
  assert.throws(()=>cli(root,['add',writeRecord(directory,retry)]),/conflicting metadata/);
});

const projectRoot = fileURLToPath(new URL('../',import.meta.url));
function gitAt(cwd, ...args) {
  return execFileSync('git', [
    '-c','user.name=Oncofolio Test','-c','user.email=oncofolio-test@example.invalid',
    '-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null', ...args,
  ], { cwd, encoding:'utf8', stdio:['ignore','pipe','pipe'] }).trim();
}

function contributionRepo(t) {
  const { directory, root } = temporaryRegistry(t);
  const repository = join(directory,'repository');
  mkdirSync(repository);
  cpSync(root,join(repository,'registry'),{ recursive:true });
  for (const path of ['scripts','lib','schemas','.github','.gitignore','package.json','README.md']) {
    cpSync(join(projectRoot,path),join(repository,path),{ recursive:true });
  }
  gitAt(repository,'init','-qb','main');
  gitAt(repository,'add','.');
  gitAt(repository,'commit','-qm','Initial registry');
  const base = gitAt(repository,'rev-parse','HEAD');
  return { directory, repository, base };
}

function githubCheck(cwd, eventName, event, reviewers = '') {
  const eventFile = join(dirname(cwd),'github-event.json');
  writeFileSync(eventFile,JSON.stringify(event));
  return execFileSync(process.execPath, ['scripts/check-github-contribution.mjs'], {
    ...cliOptions(join(cwd,'registry'),'1',cwd),
    env: { ...process.env, GITHUB_EVENT_NAME:eventName, GITHUB_EVENT_PATH:eventFile, ONCOFOLIO_REGISTRY:join(cwd,'registry'), ONCOFOLIO_REVIEWER:'1', ONCOFOLIO_REVIEWERS:reviewers },
  });
}

function pullRequest(base, { login = 'fixture-contributor', association = 'CONTRIBUTOR', fork = false } = {}) {
  return { pull_request: {
    base: { sha:base, repo:{ full_name:'fixture/upstream' } },
    head: { repo:{ full_name:fork ? 'fixture-contributor/upstream' : 'fixture/upstream' } },
    author_association:association, user:{ login },
  } };
}

function commitRegistry(cwd, message) {
  gitAt(cwd,'add','registry');
  gitAt(cwd,'commit','-qm',message);
  return gitAt(cwd,'rev-parse','HEAD');
}

test('rehearses a fork PR on an advanced base through review, correction and main push', async t => {
  const { directory, repository, base } = contributionRepo(t);
  const upstream = join(directory,'upstream.git');
  const fork = join(directory,'fork.git');
  const contributor = join(directory,'contributor');
  gitAt(directory,'clone','-q','--bare',repository,upstream);
  gitAt(directory,'clone','-q','--bare','--no-hardlinks',upstream,fork);
  gitAt(directory,'clone','-q',fork,contributor);
  gitAt(contributor,'switch','-qc','codex/fork-finding');

  const contributorRoot = join(contributor,'registry');
  const original = loadRegistry(contributorRoot).current.get(example);
  const input = join(directory,'fork-evidence.txt');
  writeFileSync(input,'Artificial evidence for an unfamiliar source manifest.\n');
  const hash = cli(contributorRoot,['artifact',input],'0',contributor).trim();
  const bundle = { ...original, id:'fork-sample', title:'Fork contribution fixture', createdAt:'2026-12-12T10:00:00Z', state:'Draft',
    sources:[{...original.sources[0],id:'fork-evidence-catalog',repository:'Fork Evidence Catalog',studyId:'FEC-001',accession:'FEC-001'}],
    artifacts:[{...original.artifacts[0],name:'fork-evidence.txt',sha256:hash}],
  };
  assert.match(cli(contributorRoot,['validate',writeRecord(directory,bundle)],'0',contributor),/Valid finding bundle/);
  assert.throws(()=>cli(contributorRoot,['add',writeRecord(directory,bundle)],'0',contributor),/publication state/);
  const published = { ...bundle,state:'Published' };
  cli(contributorRoot,['add',writeRecord(directory,published)],'0',contributor);
  gitAt(contributor,'add','registry');
  assert.match(cli(contributorRoot,['check',base],'0',contributor),/receipts checked/);
  const forkHead = commitRegistry(contributor,'Submit a new finding');
  gitAt(contributor,'push','-q','origin','codex/fork-finding');

  const upstreamRoot = join(repository,'registry');
  const baseFinding = { ...original,id:'new-upstream-sample',title:'Upstream addition while fork is open' };
  cli(upstreamRoot,['add',writeRecord(directory,baseFinding)],'0',repository);
  const newBase = commitRegistry(repository,'Advance the base registry');
  gitAt(repository,'fetch','-q',fork,'refs/heads/codex/fork-finding');
  gitAt(repository,'merge','-q','--no-ff','--no-edit','FETCH_HEAD');
  assert.equal(gitAt(repository,'rev-parse','HEAD^1'),newBase);
  assert.equal(gitAt(repository,'rev-parse','HEAD^2'),forkHead);
  assert.match(githubCheck(repository,'pull_request',pullRequest(newBase,{fork:true})),/20 findings, 5 assessment events, 30 SHA-256 receipts/);
  assert.match(githubCheck(repository,'push',{before:newBase}),/receipts checked/);
  const merged = gitAt(repository,'rev-parse','HEAD');

  const event = { ...loadRegistry(upstreamRoot).assessments[0],id:'fork-sample-assessment',findingId:published.id,version:1,assertionId:published.assertions[0].id,
    assessedAt:'2026-12-13T10:00:00Z',evidenceHashes:[hash],
  };
  gitAt(repository,'switch','-qc','codex/maintainer-review');
  cli(upstreamRoot,['assess',writeRecord(directory,event)],'1',repository);
  const review = commitRegistry(repository,'Add a scoped assessment');
  const member = pullRequest(merged,{login:'fixture-reviewer',association:'MEMBER'});
  assert.throws(()=>githubCheck(repository,'pull_request',member),/maintainer-only/);
  assert.throws(()=>githubCheck(repository,'pull_request',pullRequest(merged,{login:'fixture-reviewer',association:'MEMBER',fork:true}),'fixture-reviewer'),/maintainer-only/);
  assert.throws(()=>githubCheck(repository,'pull_request',pullRequest(merged,{login:'fixture-collaborator',association:'COLLABORATOR'})),/maintainer-only/);
  assert.match(githubCheck(repository,'pull_request',member,'other-reviewer, Fixture-Reviewer'),/6 assessment events/);
  assert.match(githubCheck(repository,'pull_request',pullRequest(merged,{login:'fixture-owner',association:'OWNER'})),/6 assessment events/);

  const correction = { ...published,version:2,state:'Revised',revisionNote:'Clarifies scope.',createdAt:'2026-12-14T10:00:00Z' };
  cli(upstreamRoot,['add',writeRecord(directory,correction)],'0',repository);
  commitRegistry(repository,'Append a corrected finding version');
  assert.match(githubCheck(repository,'pull_request',pullRequest(review,{fork:true})),/6 assessment events/);
  const revised = loadRegistry(upstreamRoot);
  assert.equal(revised.current.get(published.id).version,2);
  assert.equal(revised.assessments.find(item=>item.id===event.id).version,1);
  const request = await start(t,upstreamRoot);
  const originalVersion = await (await request(`/v1/findings/${published.id}/versions/1`)).json();
  assert.equal(originalVersion.assessments[0].id,event.id);
  const evidence = await request(`/artifacts/${hash}?filename=fork-evidence.txt`);
  assert.equal(evidence.status,200);
  assert.equal(digest(Buffer.from(await evidence.arrayBuffer())),hash);
});

test('checks code-only PRs, initial pushes and attempts to edit or delete published versions', t => {
  const { repository, base } = contributionRepo(t);
  const original = join(repository,'registry','findings',example,'v1.json');
  assert.match(githubCheck(repository,'push',{ before:'0'.repeat(40) }),/18 findings/);
  writeFileSync(join(repository,'README.md'),'# GitHub workflow documentation change\n');
  gitAt(repository,'commit','-qam','Document the contribution workflow');
  assert.match(githubCheck(repository,'pull_request',pullRequest(base,{fork:true})),/receipts checked/);
  const doc = gitAt(repository,'rev-parse','HEAD');
  const previous = readJSON(original);
  writeFileSync(original,JSON.stringify({ ...previous,title:'Edited historical record' }));
  const rewrite = commitRegistry(repository,'Try to replace a published version');
  assert.throws(()=>githubCheck(repository,'pull_request',pullRequest(doc)),/immutable/);
  assert.throws(()=>githubCheck(repository,'push',{before:doc}),/immutable/);
  gitAt(repository,'switch','-qc','codex/record-removal',doc);
  rmSync(original);
  commitRegistry(repository,'Try to remove a published finding');
  assert.throws(()=>githubCheck(repository,'pull_request',pullRequest(doc)),/immutable/);
  assert.notEqual(gitAt(repository,'rev-parse','HEAD'),rewrite);
  assert.throws(()=>githubCheck(repository,'pull_request',pullRequest('0'.repeat(40))),/existing base commit/);
  assert.throws(()=>githubCheck(repository,'pull_request',pullRequest('invalid')),/invalid base commit SHA/);
});

test('establishes a new baseline only for a forced replacement with an empty root commit', t => {
  const { repository, base } = contributionRepo(t);
  const registry = join(repository,'registry');
  gitAt(repository,'rm','-qr','registry');
  mkdirSync(registry);
  writeFileSync(join(registry,'.gitkeep'),'');
  gitAt(repository,'add','registry');
  const tree = gitAt(repository,'write-tree');
  const initial = gitAt(repository,'commit-tree',tree,'-m','Initial commit');
  gitAt(repository,'switch','--detach',initial);
  const event = { before:base, after:initial, ref:'refs/heads/main', forced:true };
  assert.match(githubCheck(repository,'push',event),/0 findings, 0 assessment events, 0 SHA-256 receipts/);
  assert.throws(()=>githubCheck(repository,'push',{ ...event,forced:false }),/Unexpected registry entry|immutable/);
  gitAt(repository,'commit','--allow-empty','-qm','Append a commit');
  const descendant = gitAt(repository,'rev-parse','HEAD');
  assert.throws(()=>githubCheck(repository,'push',{ ...event,after:descendant }),/Unexpected registry entry|immutable/);
});

test('checks source manifests against the proposed merge and accepts a corrected proposal', t => {
  const { directory, repository, base } = contributionRepo(t);
  const root = join(repository,'registry');
  const fixture = loadRegistry(root).current.get(example);
  const source = { ...fixture.sources[0],id:'merged-source',studyId:'MERGED-01',accession:'MERGED-01' };
  const left = { ...fixture,id:'merge-finding-a',sources:[{...source,title:'First source manifest'}] };
  const right = { ...fixture,id:'merge-finding-b',sources:[{...source,title:'Inconsistent source manifest'}] };
  cli(root,['add',writeRecord(directory,left)],'0',repository);
  const advancedBase = commitRegistry(repository,'Publish the source manifest');
  gitAt(repository,'switch','-qc','codex/parallel-finding',base);
  cli(root,['add',writeRecord(directory,right)],'0',repository);
  commitRegistry(repository,'Propose a separate finding against the older base');
  assert.match(githubCheck(repository,'pull_request',pullRequest(base,{fork:true})),/19 findings/);

  gitAt(repository,'switch','-qc','codex/proposed-merge',advancedBase);
  gitAt(repository,'merge','-q','--no-ff','--no-edit','codex/parallel-finding');
  assert.throws(()=>githubCheck(repository,'pull_request',pullRequest(advancedBase,{fork:true})),/conflicting metadata/);
  gitAt(repository,'switch','-q','codex/parallel-finding');
  const rightPath = join(root,'findings',right.id,'v1.json');
  writeFileSync(rightPath,JSON.stringify({...right,sources:left.sources}));
  commitRegistry(repository,'Reference the canonical source manifest');
  gitAt(repository,'switch','-qc','codex/resolved-merge',advancedBase);
  gitAt(repository,'merge','-q','--no-ff','--no-edit','codex/parallel-finding');
  assert.match(githubCheck(repository,'pull_request',pullRequest(advancedBase,{fork:true})),/20 findings/);
});

test('blocks committed PR bundles with missing, altered or unreferenced evidence', t => {
  const { directory, repository, base } = contributionRepo(t);
  const root = join(repository,'registry');
  const fixture = loadRegistry(root).current.get(example);
  const evidence = join(directory,'incoming-evidence.txt');
  writeFileSync(evidence,'Artificial evidence bytes expected in the pull request.\n');
  const hash = cli(root,['artifact',evidence],'0',repository).trim();
  const storedPath = join(root,'artifacts',hash);
  const proposed = { ...fixture,id:'pr-evidence-check',artifacts:[{...fixture.artifacts[0],name:'incoming-evidence.txt',sha256:hash}] };
  cli(root,['add',writeRecord(directory,proposed)],'0',repository);
  const correct = commitRegistry(repository,'Add a finding and its evidence');
  assert.match(githubCheck(repository,'pull_request',pullRequest(base,{fork:true})),/30 SHA-256 receipts/);

  rmSync(storedPath);
  commitRegistry(repository,'Omit the evidence file');
  assert.throws(()=>githubCheck(repository,'pull_request',pullRequest(base,{fork:true})),/missing artifact/);
  writeFileSync(storedPath,'Unexpected evidence bytes in this version.\n');
  commitRegistry(repository,'Include mismatched bytes');
  assert.throws(()=>githubCheck(repository,'pull_request',pullRequest(base,{fork:true})),/Artifact SHA-256 does not match/);

  gitAt(repository,'switch','-qc','codex/extra-evidence',correct);
  writeFileSync(evidence,'An extra receipt that no finding references.\n');
  cli(root,['artifact',evidence],'0',repository);
  commitRegistry(repository,'Include an unattached receipt');
  assert.throws(()=>githubCheck(repository,'pull_request',pullRequest(base,{fork:true})),/Unreferenced artifact/);
});

test('starts an empty registry checkout and offers a stable draft for the first contribution', async t => {
  const directory = mkdtempSync(join(tmpdir(),'oncofolio-empty-'));
  t.after(() => rmSync(directory,{recursive:true,force:true}));
  const root = join(directory,'registry');
  mkdirSync(root);
  const request = await start(t,root);
  assert.equal((await (await request('/v1/findings')).json()).total,0);
  const response = await request('/v1/example');
  assert.equal(response.status,200);
  const draft = await response.json();
  assert.equal(draft.version,1);
  assert.equal(draft.state,'Draft');
  assert.equal(draft.artifacts.length,0);
  assert.equal((await validate(request,draft)).status,200);
  const id = 'first-published-example';
  cli(root,['add',writeRecord(directory,{ ...draft,id,state:'Published'})]);
  assert.equal((await request(`/v1/findings/${id}`)).status,200);
  const input = join(directory,'artifact.txt');
  writeFileSync(input,'First evidence receipt.\n');
  assert.match(cli(root,['artifact',input]),/^[a-f0-9]{64}\n$/);
});

test('keeps the submission example usable after the sample finding is withdrawn', async t => {
  const { directory, root } = temporaryRegistry(t);
  const request = await start(t,root);
  const original = loadRegistry(root).current.get(example);
  const withdrawn = { ...original,version:2,state:'Withdrawn',revisionNote:'Withdraw the fixture.',createdAt:'2026-12-12T10:00:00Z' };
  cli(root,['add',writeRecord(directory,withdrawn)]);
  const starter = await (await request('/v1/example')).json();
  assert.equal(starter.version,1);
  assert.equal(starter.state,'Draft');
  assert.equal((await validate(request,starter)).status,200);
});

test('keeps contributor credits reachable when a later version has different contributors', async t => {
  const { directory, root } = temporaryRegistry(t);
  const request = await start(t,root);
  const original = loadRegistry(root).current.get(example);
  const contributor = { ...original.contributors[0],id:'archived-credit',name:'Archived Credit',roles:['Curator'] };
  const first = { ...original,id:'credit-history-example',contributors:[contributor] };
  const revision = { ...first,version:2,state:'Revised',revisionNote:'Updates contributor credits for this version.',createdAt:'2026-12-12T10:00:00Z',contributors:original.contributors };
  for (const record of [first,revision]) cli(root,['add',writeRecord(directory,record)]);
  const directoryView = await (await request('/v1/directory')).json();
  assert.ok(directoryView.contributors.some(author=>author.id===contributor.id));
  const archived = directoryView.archivedFindings.find(record=>record.id===first.id && record.version===1);
  assert.deepEqual(archived.contributors,[contributor]);
  assert.ok(directoryView.findings.some(record=>record.id===first.id && record.version===2));
});

test('scopes matching accessions to their repository and recognizes an explicit study mirror', async t => {
  const { root } = temporaryRegistry(t);
  const request = await start(t,root);
  const record = loadRegistry(root).current.get(example);
  const original = record.sources[0];
  const findRelated = async (id,source) => {
    const response = await validate(request,{ ...record,id,title:`Related work test ${id}`,sources:[source] });
    assert.equal(response.status,200);
    return (await response.json()).related;
  };
  const other = { ...original,id:'other-archive',repository:'Different Archive',studyId:'UNRELATED-01' };
  assert.ok(!(await findRelated('unrelated-accession',other)).some(item=>item.id===record.id));
  const sameRepository = { ...other,repository:original.repository };
  assert.ok((await findRelated('matching-accession',sameRepository)).some(item=>item.id===record.id));
  const mirror = { ...other,accession:'MIRROR-01',studyId:original.studyId,relationship:'mirror' };
  assert.ok((await findRelated('matching-study',mirror)).some(item=>item.id===record.id));
});

test('preflight detects registry files missing from the proposed Git snapshot', t => {
  const { directory, repository, base } = contributionRepo(t);
  const root = join(repository,'registry');
  const original = loadRegistry(root).current.get(example);
  const input = join(directory,'unstaged-evidence.txt');
  writeFileSync(input,'Bytes omitted from the Git snapshot.\n');
  const hash = cli(root,['artifact',input],'0',repository).trim();
  const record = { ...original,id:'preflight-example',artifacts:[{...original.artifacts[0],name:'unstaged-evidence.txt',sha256:hash}] };
  cli(root,['add',writeRecord(directory,record)],'0',repository);
  const target = `registry/findings/${record.id}/v1.json`;
  gitAt(repository,'add',target);
  const preflight = () => cli(root,['check',base],'0',repository);
  assert.throws(preflight,/Stage or commit.*registry|Untracked registry/);
  gitAt(repository,'add','registry');
  assert.match(preflight(),/receipts checked/);
  writeFileSync(join(repository,target),JSON.stringify({ ...record,title:'Changed after staging' }));
  assert.throws(preflight,/Stage or commit.*registry/);
  gitAt(repository,'add',target);
  assert.match(preflight(),/receipts checked/);
});

test('accepts timezone-offset dates and rejects impossible calendar dates', async t => {
  const { root } = temporaryRegistry(t);
  const request = await start(t,root);
  const original = loadRegistry(root).current.get(example);
  const record = { ...original,id:'timezone-example',createdAt:'2026-03-01T10:00:00+01:00' };
  assert.equal((await validate(request,record)).status,200);
  assert.equal((await validate(request,{ ...record,title:'\u{1D6FD}'.repeat(150) })).status,200);
  assert.equal((await validate(request,{ ...record,title:'\u{1D6FD}'.repeat(151) })).status,422);
  assert.equal((await validate(request,{ ...record,createdAt:'2026-02-29T10:00:00Z' })).status,422);
  assert.equal((await validate(request,{ ...record,createdAt:'2026-03-01T10:00:00+25:00' })).status,422);
  const revision = { ...original,version:2,state:'Revised',revisionNote:'Uses the same instant as v1.',createdAt:'2026-12-09T11:00:00+01:00' };
  const response = await validate(request,revision);
  assert.equal(response.status,422);
  assert.match((await response.json()).errors.join(' '),/later timestamp/);
});

test('handles request byte limits and rejects malformed Unicode without changing the registry', async t => {
  const { directory, root } = temporaryRegistry(t);
  const request = await start(t,root);
  const body = JSON.stringify({ ...loadRegistry(root).current.get(example),id:'payload-boundary-test',title:'Replace me' });
  const limit = 256*1024;
  const post = (body, options = {}) => request('/v1/validate',{method:'POST',headers:{'Content-Type':'application/json'},body,...options});
  const atLimit = body.padEnd(limit,' ');
  assert.equal((await post(atLimit)).status,200);
  const stream = new ReadableStream({start(controller) {
    controller.enqueue(Buffer.from(atLimit));
    controller.enqueue(Buffer.from(' '));
    controller.close();
  }});
  assert.equal((await post(stream,{duplex:'half'})).status,413);
  const invalidBytes = Buffer.from(body);
  invalidBytes[invalidBytes.indexOf('Replace me')] = 255;
  assert.equal((await post(invalidBytes)).status,400);
  const damagedBundle = join(directory,'damaged.json');
  writeFileSync(damagedBundle,invalidBytes);
  assert.throws(()=>cli(root,['validate',damagedBundle]),/encoded data was not valid/);
  assert.equal((await post(body)).status,200);
  assert.equal((await request('/v1/findings/payload-boundary-test')).status,404);
  assert.equal((await (await request('/v1/findings')).json()).total,18);
});

test('preflight accounts for evidence files ignored by local Git settings', t => {
  const { directory, repository, base } = contributionRepo(t);
  const root = join(repository,'registry');
  const original = loadRegistry(root).current.get(example);
  const input = join(directory,'ignored-evidence.txt');
  writeFileSync(input,'An evidence file omitted from both staged and untracked checks.\n');
  const hash = cli(root,['artifact',input],'0',repository).trim();
  const receiptPath = `registry/artifacts/${hash}`;
  writeFileSync(join(repository,'.git','info','exclude'),`/${receiptPath}\n`);
  const record = { ...original,id:'ignored-evidence-example',artifacts:[{...original.artifacts[0],name:'ignored-evidence.txt',sha256:hash}] };
  cli(root,['add',writeRecord(directory,record)],'0',repository);
  gitAt(repository,'add',`registry/findings/${record.id}`);
  assert.throws(()=>cli(root,['check',base],'0',repository),/missing from the Git snapshot|Untracked registry/);
  gitAt(repository,'add','-f',receiptPath);
  assert.match(cli(root,['check',base],'0',repository),/30 SHA-256 receipts/);
});

test('registers evidence at the size limit and rejects an oversize file without a receipt', t => {
  const { directory, root } = temporaryRegistry(t);
  const maxBytes = 8*1024*1024;
  const file = join(directory,'sized-evidence.txt');
  const allowed = Buffer.alloc(maxBytes,65);
  writeFileSync(file,allowed);
  const hash = cli(root,['artifact',file]).trim();
  assert.equal(hash,digest(allowed));
  assert.deepEqual(artifactBytes(root,hash),allowed);
  const tooLarge = Buffer.concat([allowed,Buffer.from('x')]);
  writeFileSync(file,tooLarge);
  assert.throws(()=>cli(root,['artifact',file]),/8 MiB or less/);
  assert.throws(()=>artifactBytes(root,digest(tooLarge)),/ENOENT/);
});

test('presents reported measurements separately from synthetic illustrations', () => {
  const figure = { style:'spatial',measurements:[{value:.5,lower:.1,upper:.9}] };
  assert.equal(figureMode({synthetic:true,figure},true),'tissue');
  assert.equal(figureMode({synthetic:true,figure}),'data');
  assert.equal(figureMode({synthetic:false,figure},true),'data');
  assert.equal(figureMode({synthetic:false,figure:{style:'spatial'}},true),null);
  assert.equal(figureMode({synthetic:false,figure:{style:'network'}}),null);
  assert.equal(figureMode({synthetic:true,figure:{style:'network'}}),'schematic');
  assert.equal(figureMode({synthetic:true}),null);
});

test('uses finite chart positions for tiny, extreme and all-zero intervals', () => {
  const tiny = measurementAxis([{value:5e-10,lower:1e-10,upper:9e-10}]);
  assert.ok(tiny.project(5e-10) > tiny.project(0));
  assert.ok(tiny.ticks.some(tick=>tick.label.includes('e-10')));
  const extreme = measurementAxis([{value:0,lower:-Number.MAX_VALUE,upper:Number.MAX_VALUE}]);
  assert.ok(extreme.ticks.every(tick=>Number.isFinite(tick.position) && !tick.label.includes('Infinity')));
  assert.ok(extreme.project(-Number.MAX_VALUE) < extreme.project(0));
  assert.ok(extreme.project(0) < extreme.project(Number.MAX_VALUE));
  const zero = measurementAxis([{value:0,lower:0,upper:0}]);
  assert.equal(zero.ticks[0].label,'0');
  assert.ok(Number.isFinite(zero.project(0)));
});

test('serializes a burst of 16 valid CLI contributions without losing submissions', async t => {
  const { directory, root } = temporaryRegistry(t);
  const fixture = loadRegistry(root).current.get(example);
  const records = Array.from({length:16}, (_,i)=>({ ...fixture,id:`concurrent-burst-${i}` }));
  const results = await Promise.allSettled(records.map(record=>runFile(process.execPath,[cliPath,'add',writeRecord(directory,record)],cliOptions(root))));
  const rejected = results.filter(result=>result.status==='rejected');
  assert.equal(rejected.length,0,rejected.map(result=>result.reason.stderr.trim()).join(' | '));
  const registry = loadRegistry(root);
  assert.equal(registry.current.size,seedIds.length+records.length);
  assert.ok(records.every(record=>registry.current.has(record.id)));
});

test('validates a burst of 24 independent contribution branches as main advances', async t => {
  const { directory, repository, base } = contributionRepo(t);
  const fixture = loadRegistry(join(repository,'registry')).current.get(example);
  const sharedSource = { ...fixture.sources[0],id:'burst-shared-archive',repository:'Synthetic burst archive',studyId:'BURST-001',accession:'BURST-001' };
  const cases = Array.from({length:24}, (_,i)=>({ i, kind:i<16?'valid':i<20?'source conflict':i<22?'missing evidence':'unreferenced evidence' }));
  const gitAsync = (cwd,...args) => runFile('git',[
    '-c','user.name=Oncofolio Test','-c','user.email=oncofolio-test@example.invalid',
    '-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null', ...args,
  ],{cwd,encoding:'utf8'});
  async function prepare(item) {
    const checkout = join(directory,`contributor-${item.i}`);
    await gitAsync(directory,'clone','-q','--shared',repository,checkout);
    const root = join(checkout,'registry');
    const call = (...args) => runFile(process.execPath,[cliPath,...args],cliOptions(root,'0',checkout));
    const input = join(directory,`burst-evidence-${item.i}.txt`);
    writeFileSync(input,item.kind === 'missing evidence' ? `Missing synthetic fixture ${item.i}.\n` : 'Shared synthetic burst evidence.\n');
    const hash = (await call('artifact',input)).stdout.trim();
    const record = {
      ...fixture,id:`branch-burst-${item.i}`,title:`Parallel contribution ${item.i}`,
      sources:[item.kind==='source conflict'?{...sharedSource,title:`Competing source ${item.i}`} : sharedSource],
      artifacts:[{...fixture.artifacts[0],name:`evidence-${item.i}.txt`,sha256:hash}],
    };
    await call('add',writeRecord(directory,record));
    if (item.kind==='missing evidence') rmSync(join(root,'artifacts',hash));
    if (item.kind==='unreferenced evidence') {
      writeFileSync(input,`Unreferenced synthetic fixture ${item.i}.\n`);
      await call('artifact',input);
    }
    await gitAsync(checkout,'add','registry');
    await gitAsync(checkout,'commit','-qm',`Propose synthetic finding ${item.i}`);
    const preflight = call('check',base);
    if (item.kind==='missing evidence') await assert.rejects(preflight,/missing artifact/);
    else if (item.kind==='unreferenced evidence') await assert.rejects(preflight,/Unreferenced artifact/);
    else assert.match((await preflight).stdout,/receipts checked/);
    return { ...item, checkout, id:record.id };
  }
  const proposals = [];
  for (let i=0;i<cases.length;i+=6) proposals.push(...await Promise.all(cases.slice(i,i+6).map(prepare)));
  for (const proposal of proposals) {
    gitAt(repository,'switch','-q','main');
    const currentBase = gitAt(repository,'rev-parse','HEAD');
    gitAt(repository,'fetch','-q',proposal.checkout,'HEAD');
    const candidateBranch = `codex/burst-candidate-${proposal.i}`;
    gitAt(repository,'switch','-qc',candidateBranch);
    gitAt(repository,'merge','-q','--no-ff','--no-edit','FETCH_HEAD');
    const check = () => githubCheck(repository,'pull_request',pullRequest(currentBase,{fork:true}));
    if (proposal.kind === 'valid') {
      assert.match(check(),/receipts checked/);
      gitAt(repository,'switch','-q','main');
      gitAt(repository,'merge','-q','--ff-only',candidateBranch);
    } else {
      const message = { 'source conflict':/conflicting metadata/, 'missing evidence':/missing artifact/, 'unreferenced evidence':/Unreferenced artifact/ }[proposal.kind];
      assert.throws(check,message);
    }
  }
  gitAt(repository,'switch','-q','main');
  const registry = loadRegistry(join(repository,'registry'));
  assert.equal(registry.current.size,seedIds.length+16);
  for (const proposal of proposals) assert.equal(registry.current.has(proposal.id),proposal.kind==='valid');
});
