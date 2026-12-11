import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.mjs';
import { digest, loadRegistry, readJSON } from '../lib/registry.mjs';

const large = process.argv[2] === '--large';
const findingCount = large ? 2400 : 800;
const clientCount = large ? 64 : 32;
const requestCount = large ? 960 : 320;
const artifactBytes = Buffer.alloc(64 * 1024, 65);
const hash = digest(artifactBytes);
const starter = readJSON(new URL('../examples/finding.json', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'oncofolio-contribution-stress-'));
const firstFinding = 'stress-record-0000';
const artifact = { name:'stress-input.txt', sha256:hash, mediaType:'text/plain', role:'source', sharing:'public', description:'Generated load-test attachment.' };
const reviewer = { id:'synthetic-load-reviewer', name:'Synthetic Load Reviewer', kind:'human', roles:['Reviewer'], conflicts:'Synthetic load test.' };

function seedRegistry() {
  mkdirSync(join(root, 'artifacts'));
  writeFileSync(join(root, 'artifacts', hash), artifactBytes);
  for (let i = 0; i < findingCount; i++) {
    const id = `stress-record-${String(i).padStart(4,'0')}`;
    const folder = join(root, 'findings', id);
    mkdirSync(folder, { recursive:true });
    const links = i % 4 === 3 ? [{ findingId:firstFinding, version:1, assertionId:'main-claim', type:'extends', note:'Synthetic follow-up link.' }] : [];
    const record = {
      ...starter, id, state:'Published', title:`Synthetic load fixture ${i}`, artifacts:[artifact], relationships:links,
      createdAt: links.length ? '2026-01-02T10:00:00Z' : '2026-01-01T10:00:00Z',
    };
    writeFileSync(join(folder,'v1.json'), JSON.stringify(record));
  }
}

function scenario(i) {
  const draft = { ...starter, id:`stress-proposal-${i}`, title:`Synthetic proposal ${i}`, createdAt:'2026-01-03T10:00:00Z' };
  const event = {
    schemaVersion:1, id:`stress-assessment-${i}`, findingId:firstFinding, version:1, assertionId:'main-claim',
    dimension:'Methodological review', state:'Mixed', assessor:reviewer, assessedAt:'2026-01-03T10:00:00Z',
    basis:'Synthetic review for concurrent workflow testing.', scope:'One generated assertion.', evidenceHashes:[hash],
    independence:['analyst'], validator:'Load test', synthetic:true,
  };
  const success = data => assert.equal(data.valid,true);
  const errorContains = text => data => assert.ok(data.errors.some(error=>error.includes(text)), JSON.stringify(data));
  const post = (label, path, body, status, verify) => ({ label, path, status, verify, options:{ method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) } });
  switch (i % 8) {
    case 0:
    case 1: return post('valid draft','/v1/validate', draft,200,success);
    case 2: return post('source conflict','/v1/validate', {...draft,sources:[{...draft.sources[0],title:'Conflicting source metadata'}]},422,errorContains('conflicting metadata'));
    case 3: return post('missing follow-up target','/v1/validate', {...draft,relationships:[{findingId:'nonexistent-stress-target',version:1,assertionId:'missing-claim',type:'extends',note:'Synthetic missing target.'}]},422,errorContains('missing'));
    case 4: return post('valid assessment','/v1/validate-assessment',event,200,success);
    case 5: return post('assessment with unknown receipt','/v1/validate-assessment',{...event,evidenceHashes:['0'.repeat(64)]},422,errorContains('absent from the version reviewed'));
    case 6: return { label:'index and follow-up count', path:`/v1/findings?q=${firstFinding}`, status:200, verify(data) {
      assert.equal(data.total,findingCount);
      assert.equal(data.findings.length,1);
      assert.equal(data.findings[0].followupCount,findingCount / 4);
    } };
    default: return { label:'artifact download', path:`/artifacts/${hash}?filename=${artifact.name}`, status:200, download:true };
  }
}

function timeSummary(samples) {
  const sorted = [...samples].sort((a,b)=>a-b);
  const percentile = fraction => Math.round(sorted[Math.ceil(sorted.length * fraction) - 1]);
  return { requests:sorted.length, p50Ms:percentile(.5), p95Ms:percentile(.95), p99Ms:percentile(.99), maxMs:percentile(1) };
}

let app;
try {
  seedRegistry();
  app = createApp({ root });
  app.listen(0,'127.0.0.1');
  await once(app,'listening');
  const base = `http://127.0.0.1:${app.address().port}`;
  const samples = new Map();
  let peakInFlight = 0;
  let inFlight = 0;
  const began = performance.now();
  const workers = Array.from({ length:clientCount }, (_, client) => (async () => {
    for (let i=client;i<requestCount;i+=clientCount) {
      const spec = scenario(i);
      const start = performance.now();
      peakInFlight = Math.max(peakInFlight,++inFlight);
      try {
        const response = await fetch(new URL(spec.path,base), { ...spec.options, signal:AbortSignal.timeout(60_000) });
        assert.equal(response.status,spec.status,`Request ${i}: ${spec.label}`);
        if (spec.download) {
          assert.equal(response.headers.get('content-disposition'),`attachment; filename="${artifact.name}"`);
          assert.equal(digest(Buffer.from(await response.arrayBuffer())),hash);
        } else spec.verify(await response.json());
      } finally { inFlight--; }
      if (!samples.has(spec.label)) samples.set(spec.label,[]);
      samples.get(spec.label).push(performance.now()-start);
    }
  })());
  const results = await Promise.allSettled(workers);
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  const elapsedMs = Math.round(performance.now()-began);
  const registry = loadRegistry(root);
  assert.equal(registry.current.size,findingCount);
  assert.equal(registry.assessments.length,0);
  const allSamples = [...samples.values()].flat();
  assert.equal(allSamples.length,requestCount);
  console.log(JSON.stringify({ findings:findingCount, peakInFlight, elapsedMs, overall:timeSummary(allSamples),
    scenarios:Object.fromEntries([...samples.entries()].sort().map(([name,values])=>[name,timeSummary(values)])) },null,2));
} finally {
  if (app?.listening) await new Promise(resolve=>app.close(resolve));
  rmSync(root,{recursive:true,force:true});
}
