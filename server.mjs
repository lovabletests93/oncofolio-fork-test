import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { artifactBytes, assessmentErrors, defaultRoot, dimensions, filterFindings, findingDetail, findingErrors, findingView, loadRegistry, profiles, relatedRecords, types } from './lib/registry.mjs';
import { assessmentSchema, findingSchema, parseJSON } from './lib/schema.mjs';

const publicFiles = new Map([
  ['/app.js', ['app.js', 'text/javascript']], ['/figures.js', ['figures.js', 'text/javascript']],
  ['/styles.css', ['styles.css', 'text/css']], ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
  ['/submit.txt', ['submit.txt', 'text/plain']],
]);
const pageShell = readFileSync(new URL('./public/index.html', import.meta.url), 'utf8');
function renderPage(title, content) {
  return pageShell.replace('<!-- page-title -->', title).replace('<!-- page-content -->', () => content);
}
const html = renderPage('Oncofolio · Cancer discovery index', '<p class="empty">Loading the registry…</p>');
const legalPage = renderPage('Legal disclaimer · Oncofolio', readFileSync(new URL('./public/legal.html', import.meta.url), 'utf8'));
const license = readFileSync(new URL('./LICENSE', import.meta.url));
const starterFinding = JSON.parse(readFileSync(new URL('./examples/finding.json', import.meta.url)));
const securityHeaders = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

function send(request, response, status, contentType, data, headers = {}) {
  response.writeHead(status, { ...securityHeaders, ...headers, 'Content-Type': contentType, 'Content-Length': Buffer.byteLength(data) });
  response.end(request.method === 'HEAD' ? undefined : data);
}
const json = (request, response, status, data, headers) => send(request, response, status, 'application/json; charset=utf-8', JSON.stringify(data), headers);

async function readBundle(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) throw Object.assign(new Error('Use application/json.'), { status: 415 });
  const maxBytes = 256 * 1024;
  if (Number(request.headers['content-length']) > maxBytes) throw Object.assign(new Error('Bundle exceeds 256 KiB.'), { status: 413 });
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > maxBytes) {
      request.resume();
      throw Object.assign(new Error('Bundle exceeds 256 KiB.'), { status: 413 });
    }
    chunks.push(chunk);
  }
  try { return parseJSON(Buffer.concat(chunks)); }
  catch { throw Object.assign(new Error('The request does not contain valid JSON.'), { status: 400 }); }
}

function index(registry, query) {
  const active = [...registry.current.values()].filter(item => !['Withdrawn', 'Superseded'].includes(item.state));
  const records = active.map(record => findingView(record, registry));
  const distinct = field => [...new Set(records.flatMap(field))].sort((a, b) => a.localeCompare(b));
  const sources = [...new Map(active.flatMap(record => record.sources).map(source => [source.id, source])).values()];
  const contributorIds = distinct(item => item.contributors.map(author => author.id));
  const countsByModality = Object.fromEntries(distinct(item => item.modality).map(modality => [modality, records.filter(item => item.modality === modality).length]));
  return {
    findings: filterFindings(records, query), total: active.length, countsByModality,
    counts: { sources: sources.length, contributors: contributorIds.length, reviews: records.filter(item => item.assessments.length).length, followups: records.filter(item => item.relationships?.length).length },
    facets: { cancers: distinct(item => item.cancer), modalities: Object.keys(countsByModality), types, targets: distinct(item => item.targets ?? []), sources, dimensions, assessmentStates: assessmentSchema.properties.state.enum },
  };
}

const detailPath = /^\/v1\/findings\/([a-z0-9][a-z0-9-]{1,63})(?:\/versions\/([1-9]\d{0,3}))?$/;
const artifactPath = /^\/artifacts\/([a-f0-9]{64})$/;
const webPath = /^\/(?:|about|activity|submit|review\/[a-z0-9-]+\/v[1-9]\d{0,3}|sources(?:\/[a-z0-9-]+)?|contributors(?:\/[a-z0-9-]+)?|findings\/[a-z0-9-]+(?:\/v\d+)?)\/?$/;

function directory(registry) {
  const findings = [...registry.current.values()].filter(item => !['Withdrawn', 'Superseded'].includes(item.state));
  const active = new Set(findings);
  const records = [...registry.versions.values()].flatMap(versions => [...versions.values()]);
  const archivedFindings = records.filter(record => !active.has(record))
    .map(({ id, version, title, createdAt, state, contributors, sources }) => ({
      id, version, title, createdAt, state, contributors,
      sources: sources.map(source => ({ id: source.id, version: source.version })),
    }))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const credits = [
    ...records.flatMap(record => record.contributors.map(author => [record.createdAt, author])),
    ...registry.assessments.map(event => [event.assessedAt, event.assessor]),
  ].sort(([left], [right]) => new Date(left) - new Date(right));
  const contributors = [...new Map(credits.map(([, author]) => [author.id, author])).values()];
  return { findings, archivedFindings, contributors, sourceVersions: [...registry.sourceVersions.values()], assessments: registry.assessments };
}

export function createApp({ root = defaultRoot } = {}) {
  loadRegistry(root);
  let pendingRead;
  function readRegistry() {
    // Requests received together can share one validated snapshot. The next batch reads the current files again.
    pendingRead ??= nextTurn().then(() => loadRegistry(root)).finally(() => { pendingRead = undefined; });
    return pendingRead;
  }
  return createServer(async (request, response) => {
    const reply = (status, data, headers) => json(request, response, status, data, headers);
    try {
      const url = new URL(request.url, 'http://localhost');
      const { pathname, searchParams } = url;
      if (request.method === 'POST' && pathname === '/v1/validate-assessment') {
        const candidate = await readBundle(request);
        const registry = await readRegistry();
        const errors = assessmentErrors(candidate, registry);
        if (!errors.length && registry.assessments.some(event => event.id === candidate.id)) errors.push('This assessment ID already exists.');
        return reply(errors.length ? 422 : 200, { valid: errors.length === 0, errors, related: [], integrity: 'A registry maintainer records this event after reviewing its provenance.' });
      }
      if (request.method === 'POST' && pathname === '/v1/validate') {
        const candidate = await readBundle(request);
        const registry = await readRegistry();
        const errors = findingErrors(candidate, registry, { checkArtifacts: false });
        if (!errors.length && registry.versions.get(candidate.id)?.has(candidate.version)) errors.push('This finding version already exists.');
        return reply(errors.length ? 422 : 200, {
          valid: errors.length === 0, errors, related: errors.length ? [] : relatedRecords(candidate, registry),
          integrity: 'Artifact receipt verification runs in the local CLI or pull request check.',
        });
      }
      if (!['GET', 'HEAD'].includes(request.method)) return reply(405, { error: 'Method not allowed.' }, { Allow: 'GET, HEAD' });
      if (publicFiles.has(pathname)) {
        const [file, mediaType] = publicFiles.get(pathname);
        return send(request, response, 200, `${mediaType}; charset=utf-8`, readFileSync(new URL(`./public/${file}`, import.meta.url)));
      }
      if (pathname === '/v1/schemas') return reply(200, { finding: findingSchema, assessment: assessmentSchema, profiles });
      if (pathname === '/v1/schemas/finding.json') return reply(200, findingSchema);
      if (pathname === '/v1/schemas/assessment.json') return reply(200, assessmentSchema);
      if (pathname === '/v1/example') return reply(200, starterFinding);
      if (pathname === '/v1/findings') return reply(200, index(await readRegistry(), searchParams));
      if (pathname === '/v1/activity') {
        const registry = await readRegistry();
        const revisions = [...registry.versions.values()].flatMap(versions => [...versions.values()].filter(item=>item.version>1).map(item=>({ id:item.id, title:item.title, version:item.version, state:item.state, summary:item.revisionNote, date:item.createdAt, actor:item.contributors.map(author=>author.name).join(', ') })));
        const reviews = registry.assessments.map(event=>({ id:event.findingId, version:event.version, title:event.dimension, summary:event.basis, state:event.state, date:event.assessedAt, actor:event.assessor.name }));
        const followups = [...registry.current.values()].filter(item=>!['Withdrawn','Superseded'].includes(item.state) && item.relationships?.length).map(item=>({ id:item.id, title:item.title, version:item.version, state:item.type, summary:item.claim, date:item.createdAt, actor:item.contributors.map(author=>author.name).join(', ') }));
        return reply(200,{ events:[...revisions,...reviews,...followups].sort((a,b)=>new Date(b.date)-new Date(a.date)) });
      }
      if (pathname === '/v1/directory') return reply(200, directory(await readRegistry()));
      const detailMatch = pathname.match(detailPath);
      if (detailMatch) {
        const [, id, version] = detailMatch;
        const registry = await readRegistry();
        const record = version ? registry.versions.get(id)?.get(Number(version)) : registry.current.get(id);
        return record ? reply(200, findingDetail(record, registry)) : reply(404, { error: 'Finding or version not found.' });
      }
      const artifactMatch = pathname.match(artifactPath);
      if (artifactMatch) {
        const [, hash] = artifactMatch;
        const filename = searchParams.get('filename');
        const registry = await readRegistry();
        const accessible = [...registry.versions.entries()].filter(([id]) => registry.current.get(id).state !== 'Withdrawn');
        const artifact = accessible.flatMap(([, versions]) => [...versions.values()].flatMap(record => record.artifacts))
          .find(item => item.sha256 === hash && (filename === null || item.name === filename));
        if (!artifact) return reply(404, { error: 'Artifact not found.' });
        return send(request, response, 200, 'application/octet-stream', artifactBytes(root, hash), {
          'Content-Disposition': `attachment; filename="${artifact.name}"`, 'Content-Security-Policy': "default-src 'none'; sandbox",
        });
      }
      if (pathname === '/license.txt') return send(request, response, 200, 'text/plain; charset=utf-8', license);
      if (pathname === '/legal' || pathname === '/legal/') return send(request, response, 200, 'text/html; charset=utf-8', legalPage);
      if (webPath.test(pathname)) return send(request, response, 200, 'text/html; charset=utf-8', html);
      return reply(404, { error: 'Page not found.' });
    } catch (error) {
      if (!error.status) console.error(error);
      if (!response.destroyed) reply(error.status ?? 500, { error: error.status ? error.message : 'Registry unavailable. Check the server log.' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = createApp();
  app.listen(Number(process.env.PORT ?? 4173), '127.0.0.1', () => {
    console.log(`Oncofolio is available at http://127.0.0.1:${app.address().port}`);
  });
}
