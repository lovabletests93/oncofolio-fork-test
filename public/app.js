import { attachFigure, figureMode, releaseFigures } from './figures.js';

const app = document.querySelector('#content');
const icon = (name, size = 16) => {
  const paths = {
    search: '<circle cx="10" cy="10" r="5.5"/><path d="m14 14 5 5"/>',
    copy: '<rect x="8" y="7" width="10" height="12" rx="1"/><path d="M14 4H5v12"/>',
    sun: '<circle cx="12" cy="12" r="3.5"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3m-17-7 2 2m10 10 2 2m0-14-2 2M7 17l-2 2"/>',
    moon: '<path d="M19 15A8 8 0 0 1 9 5a8 8 0 1 0 10 10Z"/>',
    filter: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="10" cy="18" r="2"/>',
    file: '<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    link: '<path d="M10 14 14 10m-5 7-2 2a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0m2 4a3.5 3.5 0 0 0 5 0l4-4a3.5 3.5 0 0 0-5-5l-2 2"/>',
    code: '<path d="m8 7-5 5 5 5m8-10 5 5-5 5m-2-12-4 14"/>',
  };
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
};
const escape = value => String(value ?? '').replace(/[&<>"']/g, letter => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[letter]);
const esc = escape;
const plural = (number, noun) => `${number} ${noun}${number === 1 ? '' : 's'}`;
const formatDate = date => new Intl.DateTimeFormat('en-GB', { day:'2-digit', month:'short', year:'numeric', timeZone:'UTC' }).format(new Date(date));
const idLabel = id => (id.match(/^cdx-\d+/)?.[0] ?? id).toUpperCase();
const findingURL = (id, version) => `/findings/${encodeURIComponent(id)}${version ? `/v${version}` : ''}`;
const textBlock = value => String(value ?? '').split(/\n{2,}/).map(part => `<p>${esc(part)}</p>`).join('');
const sourceURL = id => `/sources/${encodeURIComponent(id)}`;
const contributorURL = id => `/contributors/${encodeURIComponent(id)}`;
const badge = (text, tone = '') => `<span class="tag ${tone}">${esc(text)}</span>`;
const listLink = (href, value, css = '') => `<a class="${css}" href="${esc(href)}">${esc(value)}</a>`;
const tagLinks = (values, parameter) => values.map(value => listLink(`/?${parameter}=${encodeURIComponent(value)}`,value,'tag')).join('');
const stateTone = state => ['Supported','Reproduced'].includes(state) ? 'tone-positive' : ['Challenged','Failed','Withdrawn'].includes(state) ? 'tone-negative' : state === 'Mixed' ? 'tone-mixed' : '';

async function get(path) {
  const response = await fetch(path);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'The registry could not be loaded.');
  return data;
}
function show(markup) {
  releaseFigures(app);
  app.innerHTML = markup;
}
function breadcrumb(section, name) {
  return `<nav class="breadcrumbs" aria-label="Breadcrumb"><a href="/">Discovery index</a> <span>/</span> ${section ? `<a href="/${section}">${esc(section)}</a> <span>/</span>` : ''} <span aria-current="page">${esc(name)}</span></nav>`;
}
function pageHead(label, title, lead) {
  return `<div class="page-head"><div class="eyebrow">${esc(label)}</div><h1>${esc(title)}</h1><p>${esc(lead)}</p></div>`;
}
const query = new URLSearchParams(location.search);
const pathname = location.pathname.replace(/\/$/, '') || '/';
const prompt = `Read ${location.origin}/submit.txt to submit a finding.`;
const themeButton = document.querySelector('#theme');
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name=theme-color]').content = theme === 'dark' ? '#131b19' : '#f4f6f1';
  themeButton.innerHTML = icon(theme === 'dark' ? 'sun' : 'moon', 18);
  themeButton.setAttribute('aria-label', `Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`);
  try { localStorage.setItem('oncofolio-theme', theme); } catch { /* Theme remains active for this page. */ }
}
let initialTheme = 'dark';
try { if ((localStorage.getItem('oncofolio-theme') ?? localStorage.getItem('cancerdex-theme')) === 'light') initialTheme = 'light'; } catch { /* Default theme. */ }
setTheme(initialTheme);
themeButton.addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));

async function copy(text) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const area = document.createElement('textarea');
    area.className = 'clipboard-helper';
    area.value = text;
    document.body.append(area);
    area.select();
    try { if (!document.execCommand('copy')) throw new Error('Clipboard unavailable.'); }
    finally { area.remove(); }
  }
}
function downloadJSON(bundle) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(bundle,null,2)+'\n'], {type:'application/json'}));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${bundle.id}-v${bundle.version}.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function bindCopy(button, text) {
  if (!button) return;
  let timer;
  const label = button.innerHTML;
  button.onclick = async () => {
    try {
      await copy(text);
      button.innerHTML = `${icon('check')} Copied`;
    } catch { button.textContent = 'Clipboard unavailable'; }
    button.focus();
    clearTimeout(timer);
    timer = setTimeout(() => { button.innerHTML = label; }, 2000);
  };
}

function card(record, key) {
  const style = record.figure?.style ?? 'network';
  const mode = figureMode(record, true);
  const figureLabel = mode === 'tissue' ? 'Synthetic tissue illustration' : mode === 'schematic' ? 'Synthetic schematic' : record.figure?.title ?? 'Evidence summary';
  const emphasis = record.type === 'Contradiction' ? 'tone-negative' : record.type === 'Null result' ? 'tone-mixed' : '';
  return `<article class="card">
    <a class="card-link" href="${findingURL(record.id)}">
      <div class="card-figure figure-${esc(style)}">
        ${mode ? `<canvas data-chart="${key}" data-mode="${mode}" aria-hidden="true"></canvas>` : `<div class="figure-summary" aria-hidden="true">${icon('file',28)}</div>`}
        <div class="figure-id">${esc(idLabel(record.id))}</div>
        <span class="figure-modality">${esc(record.modality)}</span>
        <div class="figure-label">${esc(figureLabel)}</div>
      </div>
      <div class="card-body">
        <div class="card-kicker">${badge(record.type, emphasis)} ${record.synthetic ? badge('Synthetic') : ''}</div>
        <h3>${esc(record.title)}</h3>
        <p>${esc(record.claim)}</p>
        <div class="card-meta"><span>${esc(record.contributors.map(author => author.name).join(' · '))}</span><time datetime="${esc(record.createdAt)}">${formatDate(record.createdAt)}</time></div>
      </div>
    </a>
  </article>`;
}
function connectCards(container, records) {
  container.querySelectorAll('canvas[data-chart]').forEach(canvas => {
    attachFigure(canvas, { ...records[Number(canvas.dataset.chart)].figure, mode:canvas.dataset.mode });
  });
}
function renderCards(container, records, emptyMessage = 'No findings match these filters. Try another term or clear the filters.') {
  releaseFigures(container);
  container.innerHTML = records.length ? records.map(card).join('') : `<p class="empty">${esc(emptyMessage)}</p>`;
  connectCards(container, records);
}
function options(values, defaultLabel, key, getLabel = value => value, getValue = value => value) {
  return `<option value="">${esc(defaultLabel)}</option>${values.map(item => `<option value="${esc(getValue(item))}" ${query.get(key) === getValue(item) ? 'selected' : ''}>${esc(getLabel(item))}</option>`).join('')}`;
}
const filters = [
  ['cancer','Cancer context','cancers'],['source','Data source','sources'],['type','Contribution','types'],['target','Gene or target','targets'],['dimension','Evidence dimension','dimensions'],['assessment','Assessment state','assessmentStates'],
];
const views = [['','All findings'],['reviewed','Reviewed findings'],['replication','Replication requests'],['followups','Follow-up findings'],['contradictions','Contradictions'],['nulls','Null results']];

async function home() {
  const index = await get(`/v1/findings?${query}`);
  const { countsByModality, facets } = index;
  const sorts = [['featured','Featured'],['newest','Newest'],['followups','Follow-ups']];
  show(`<section class="hero">
      <h1>An open record of<br>cancer research.</h1>
      <p>Share a finding from any dataset with its evidence and methods. See how other researchers have reproduced, extended, or challenged it.</p>
      <div class="prompt"><a class="prompt-text" href="/submit.txt"><code>${esc(prompt)}</code></a><button class="copy-button" id="copy-prompt" type="button">Copy for your agent</button></div>
    </section>
    <section class="index" aria-labelledby="index-heading">
      <h2 class="visually-hidden" id="index-heading">Discovery index</h2>
      <div class="search-bar"><label class="search"><span>${icon('search',17)}</span><input id="search" type="search" aria-label="Search findings" placeholder="Search findings…" value="${esc(query.get('q'))}"></label><button class="button filter-toggle" type="button" id="filter-toggle" aria-controls="filter-panel" aria-expanded="false">${icon('filter',14)} Filters <span id="filter-count" class="filter-count" hidden></span></button><span class="result-count" id="result-count" role="status">${plural(index.findings.length, 'finding')}</span></div>
      <div class="filters-panel" id="filter-panel" hidden>
        <label>Index view<select data-filter="view">${options(views.slice(1), views[0][1],'view', item=>item[1], item=>item[0])}</select></label>
        ${filters.map(([name,label,key]) => `<label>${label}<select data-filter="${name}">${name === 'source' ? options(facets[key], 'Any source', name, source => source.repository, source => source.id) : options(facets[key], 'Any', name)}</select></label>`).join('')}
        <button id="clear" class="button" type="button">Clear filters</button>
      </div>
      <div class="modality-bar"><div class="modalities" aria-label="Data modality"><button type="button" data-modality="" aria-pressed="${!query.get('modality')}">All</button>${facets.modalities.map(item => `<button type="button" data-modality="${esc(item)}" aria-pressed="${query.get('modality') === item}">${esc(item)} <span>${countsByModality[item]}</span></button>`).join('')}</div><div class="sort" aria-label="Sort findings"><span>sort</span>${sorts.map(([group,label])=>`<button type="button" data-sort="${group}" aria-label="${label}" aria-pressed="${(query.get('sort')||'featured') === group}">${label}</button>`).join('')}</div></div>
      <div id="results" class="cards"></div>
    </section>`);
  bindCopy(document.querySelector('#copy-prompt'), prompt);
  const results = document.querySelector('#results');
  const filterPanel = document.querySelector('#filter-panel');
  const toggle = document.querySelector('#filter-toggle');
  const search = document.querySelector('#search');
  const sortButtons = [...document.querySelectorAll('[data-sort]')];
  const modalityButtons = [...document.querySelectorAll('[data-modality]')];
  const filterInputs = [...filterPanel.querySelectorAll('[data-filter]')];
  const filterCount = document.querySelector('#filter-count');
  const resultCount = document.querySelector('#result-count');
  let requestNumber = 0;
  let timer;
  function updateCount() {
    const applied = filterInputs.filter(input => query.has(input.dataset.filter)).length;
    filterCount.hidden = !applied;
    filterCount.textContent = applied;
  }
  function set(key, value) { if (value) query.set(key, value); else query.delete(key); }
  async function refresh() {
    clearTimeout(timer);
    const request = ++requestNumber;
    history.replaceState(null, '', query.size ? `/?${query}` : '/');
    updateCount();
    try {
      const { findings, total } = await get(`/v1/findings?${query}`);
      if (request === requestNumber) {
        resultCount.textContent = plural(findings.length, 'finding');
        renderCards(results, findings, total ? undefined : 'The registry has no published findings yet.');
      }
    } catch (error) {
      if (request === requestNumber) resultCount.textContent = error.message;
    }
  }
  toggle.onclick = () => {
    filterPanel.hidden = !filterPanel.hidden;
    toggle.setAttribute('aria-expanded', String(!filterPanel.hidden));
  };
  search.oninput = () => {
    set('q', search.value.trim());
    requestNumber++;
    clearTimeout(timer);
    timer = setTimeout(refresh, 120);
  };
  sortButtons.forEach(button => { button.onclick = () => {
    set('sort', button.dataset.sort === 'featured' ? '' : button.dataset.sort);
    sortButtons.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
    refresh();
  }; });
  filterInputs.forEach(input => { input.onchange = () => { set(input.dataset.filter, input.value); refresh(); }; });
  modalityButtons.forEach(button => { button.onclick = () => {
    set('modality', button.dataset.modality);
    modalityButtons.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
    refresh();
  }; });
  document.querySelector('#clear').onclick = () => {
    filterInputs.forEach(input => { input.value = ''; query.delete(input.dataset.filter); });
    query.delete('modality');
    modalityButtons.forEach(item => item.setAttribute('aria-pressed', String(!item.dataset.modality)));
    search.value = '';
    query.delete('q');
    refresh();
  };
  document.addEventListener('keydown', event => {
    if (event.key === '/' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.target.matches?.('input, textarea, select, [contenteditable]')) {
      event.preventDefault();
      search.focus();
    }
  });
  updateCount();
  renderCards(results, index.findings, index.total ? undefined : 'The registry has no published findings yet.');
}

function detailSection(id, title, html) {
  return `<section class="detail-section" id="${id}"><h2>${esc(title)}</h2>${html}</section>`;
}
function dataList(entries) {
  return `<dl class="data-list">${entries.filter(([, value]) => value).map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
}
function sourceDetails(source) {
  return `<div class="manifest"><div class="section-line"><h3>${listLink(sourceURL(source.id), source.title)}</h3>${badge(source.access)}</div>${dataList([
    ['Repository',esc(source.repository)],['Accession',esc(source.accession)],['Release',esc(source.version)],['Retrieved',formatDate(source.retrievedAt)],['Assay',esc(source.assay)],['Underlying study',`${esc(source.studyId)} ${badge(source.relationship)}`],['Provenance',esc(source.provenance)],['Files or query',esc(source.filesOrQuery)],['Processing',esc(source.processing)],['Overlap',esc(source.overlapNotes ?? 'Unknown')],['Reuse',esc(source.reuse)],['Source location',source.url ? listLink(source.url, source.url) : ''],['DOI',esc(source.doi)],['Source file receipts',source.fileDigests?.map(file=>`${esc(file.name)} <code>${esc(file.sha256)}</code>`).join('<br>')],['Terms',source.termsUrl ? listLink(source.termsUrl, 'Source terms') : ''],
  ])}</div>`;
}
function assessmentView(event) {
  return `<article class="assessment"><div class="section-line"><h3>${esc(event.dimension)}</h3>${badge(event.state,stateTone(event.state))}</div><p>${esc(event.basis)}</p><p class="small muted">${esc(event.scope)}</p><div class="mono meta">${listLink(contributorURL(event.assessor.id),event.assessor.name)} · ${esc(event.assessor.kind)} · ${formatDate(event.assessedAt)} · v${event.version} / ${esc(event.assertionId)}</div><details><summary>Assessment provenance</summary>${dataList([['Reviewer role',esc(event.assessor.roles.join(', '))],['Declared conflicts',esc(event.assessor.conflicts)],['Review method',esc(event.validator)],['Independence',esc(event.independence.join(', ') || 'No independence dimension claimed')],['Examined receipts',event.evidenceHashes.map(hash=>`<code>${hash}</code>`).join('<br>')],['Example',event.synthetic ? 'Synthetic review event' : '']])}</details></article>`;
}
function artifactList(artifacts) {
  if (!artifacts.length) return '<p class="muted">The contributor supplied an evidence description with no retained files.</p>';
  return `<div class="artifacts">${artifacts.map(artifact => `<article class="artifact">${icon('file',20)}<div><a href="/artifacts/${artifact.sha256}?filename=${encodeURIComponent(artifact.name)}" download>${esc(artifact.name)}</a><p>${esc(artifact.description)}</p><details><summary>SHA-256 · ${esc(artifact.role)}</summary><code>${artifact.sha256}</code></details></div><a class="button" href="/artifacts/${artifact.sha256}?filename=${encodeURIComponent(artifact.name)}" download>Download</a></article>`).join('')}</div>`;
}
async function finding(id, version) {
  const [record, schema] = await Promise.all([get(`/v1/findings/${id}${version ? `/versions/${version}` : ''}`), get('/v1/schemas')]);
  document.title = `${record.title} · Oncofolio`;
  const current = record.versions[0];
  const historical = record.version !== current.version;
  const quantitative = record.figure?.measurements?.length;
  const mode = figureMode(record);
  const unavailable = Object.values(schema.profiles).filter(item=>item.status==='unavailable');
  const covered = new Set(record.assessments.map(event => event.dimension));
  const followupURL = `/submit?finding=${encodeURIComponent(id)}&v=${record.version}&assertion=${encodeURIComponent(record.assertions[0].id)}`;
  show(`${breadcrumb('', idLabel(id))}
    <header class="finding-header">
      <div class="eyebrow">${esc(idLabel(id))} / VERSION ${record.version}</div>
      <h1>${esc(record.title)}</h1>
      <div class="finding-meta">${record.contributors.map(author=>listLink(contributorURL(author.id),author.name)).join('<span> · </span>')} <span>·</span> <time datetime="${esc(record.createdAt)}">${formatDate(record.createdAt)}</time></div>
      <div class="finding-tags">${badge(record.type)} ${badge(record.origin)} ${badge(record.state,stateTone(record.state))} ${record.synthetic ? badge('Synthetic example','tone-mixed') : ''} ${tagLinks([record.cancer], 'cancer')} ${tagLinks([record.modality], 'modality')}</div>
      ${historical ? `<p class="notice">Viewing an archived version. ${listLink(findingURL(id), `Read current version ${current.version}`)}.</p>` : ''}
      ${current.state === 'Withdrawn' ? '<p class="notice">The current record has been withdrawn. Artifact downloads are suspended for this finding.</p>' : ''}
    </header>
    <div class="finding-layout">
      <div>
        <section class="claim-box"><div class="eyebrow">Claim</div><p>${esc(record.claim)}</p></section>
        ${detailSection('evidence','Evidence',`${record.figure ? `<figure class="finding-figure">${mode ? `<div class="detail-plot"><canvas id="detail-plot" role="img" aria-label="${esc(mode === 'schematic' ? 'Synthetic schematic' : record.figure.title)}"></canvas></div>` : ''}<figcaption><strong>${esc(record.figure.title)}</strong><span>${esc(record.figure.caption)}</span></figcaption></figure>` : ''}${textBlock(record.evidence)}${quantitative ? `<div class="table-scroll"><table><caption>Reported estimates and intervals</caption><thead><tr><th scope="col">Comparison</th><th scope="col">Estimate</th><th scope="col">Lower</th><th scope="col">Upper</th></tr></thead><tbody>${record.figure.measurements.map(point=>`<tr><th scope="row">${esc(point.label)}</th><td>${point.value}</td><td>${point.lower}</td><td>${point.upper}</td></tr>`).join('')}</tbody></table></div>` : ''}${current.state !== 'Withdrawn' ? artifactList(record.artifacts) : ''}`)}
        ${detailSection('context','Context & methods',`${dataList([['Cancer relevance',esc(record.relevance)],['Biological context',esc(record.context)],['Targets',tagLinks(record.targets ?? [],'target')],['Methods',textBlock(record.methods.summary)],['Selection choices',textBlock(record.methods.selection)],['Workflow',textBlock(record.methods.workflow)],['Environment',esc(record.methods.environment)],['Evaluation',esc(record.methods.evaluation)]].map(([label,value]) => [label,value === '<p></p>' ? '' : value]))}<h3>Uncertainty & limitations</h3>${textBlock(record.uncertainty)}`)}
        ${detailSection('sources','Source manifests',record.sources.map(sourceDetails).join(''))}
        ${detailSection('assessments','Assessment history',`<p class="muted">Events below address specific assertions in version ${record.version}.</p><div class="assertions">${record.assertions.map(assertion=>`<div><code>${esc(assertion.id)}</code><p>${esc(assertion.statement)}</p></div>`).join('')}</div>${record.assessments.length ? record.assessments.map(assessmentView).join('') : '<p class="notice">No reviewer events have been recorded for this version.</p>'}<details class="coverage"><summary>General checks and specialist coverage</summary>${dataList([
          ['Metadata', 'Schema, sources and version references checked'],['Artifact integrity', record.artifacts.length ? `${plural(record.artifacts.length,'receipt')} checked` : 'No retained artifacts supplied'], ...unavailable.map(profile=>[profile.title,`${badge('Unavailable')} ${esc(profile.scope)}`]),
        ])}</details>`)}
        ${detailSection('followups','Related work & follow-ups',`${textBlock(record.priorWork)}${record.sourceReferences?.length ? `<ul>${record.sourceReferences.map(url=>`<li>${listLink(url,url)}</li>`).join('')}</ul>` : ''}
          ${record.relationships?.length ? `<h3>Examines</h3>${record.relationships.map(link=>`<div class="relationship"><div class="mono">${esc(link.type)} · v${link.version} / ${esc(link.assertionId)}</div><a href="${findingURL(link.findingId,link.version)}">${esc(idLabel(link.findingId))}</a><p>${esc(link.note)}</p></div>`).join('')}` : ''}
          <h3>Linked follow-ups to v${record.version}</h3>${record.followups.length ? record.followups.map(link=>`<div class="relationship"><div class="mono">${esc(link.type)} · ${esc(link.assertionId)}${link.archived ? ` · archived v${link.version}` : ''}</div><a href="${findingURL(link.findingId,link.version)}">${esc(link.title)}</a><p>${esc(link.note)}</p></div>`).join('') : '<p class="muted">No linked follow-ups for this version.</p>'}
          ${record.related.length ? `<h3>Exact source or title matches</h3><ul>${record.related.map(item=>`<li>${listLink(findingURL(item.id),item.title)} <span class="muted">· ${esc(item.matches.join(', '))}</span></li>`).join('')}</ul>` : ''}<a class="button primary" href="${followupURL}">Prepare a follow-up</a>`)}
        ${detailSection('history','Versions & attribution',`${record.versions.map(entry=>`<div class="history-entry"><a href="${findingURL(id,entry.version)}">Version ${entry.version}</a> ${badge(entry.state,stateTone(entry.state))} <time datetime="${esc(entry.createdAt)}">${formatDate(entry.createdAt)}</time>${entry.revisionNote ? `<p>${esc(entry.revisionNote)}</p>` : ''}</div>`).join('')}<h3>Contributions</h3>${dataList(record.contributors.map(author => [author.kind,`${listLink(contributorURL(author.id),author.name)} · ${esc(author.roles.join(', '))}<br>${esc(author.conflicts)}`]))}`)}
      </div>
      <aside class="finding-sidebar">
        <div class="side-panel"><h2>Evidence coverage</h2><ul class="coverage-list">${schema.assessment.properties.dimension.enum.map(dimension=>{
          const states = [...new Set(record.assessments.filter(event=>event.dimension===dimension).map(event=>event.state))];
          return `<li><span>${esc(dimension)}</span><span class="${covered.has(dimension) ? stateTone(states[0]) : 'muted'}">${esc(states.join(' / ') || 'Not assessed')}</span></li>`;
        }).join('')}</ul><a href="#assessments">Read the assessment history</a><a class="raw-link" href="/review/${id}/v${record.version}">Prepare an assessment</a></div>
        <div class="side-panel"><h2>On this record</h2><nav aria-label="Finding sections">${[['evidence','Evidence'],['context','Context & methods'],['sources','Source manifests'],['followups','Related work & follow-ups'],['history','Versions & attribution']].map(([key,title])=>listLink(`#${key}`,title)).join('')}</nav><a class="raw-link" href="/v1/findings/${id}/versions/${record.version}">${icon('code')} View record JSON</a></div>
      </aside>
    </div>`);
  if (mode) attachFigure(document.querySelector('#detail-plot'), {...record.figure,mode});
}

async function directory(kind, id) {
  const { findings, archivedFindings = [], contributors, assessments, sourceVersions } = await get('/v1/directory');
  const isSource = kind === 'sources';
  const items = isSource ? [...new Map(sourceVersions.map(source=>[source.id,source])).values()] : contributors;
  const match = (record, key) => (isSource ? record.sources : record.contributors).some(item=>item.id===key);
  if (id) {
    const item = items.find(item=>item.id===id);
    if (!item) throw new Error('Directory entry not found.');
    const attached = findings.filter(record=>match(record,id));
    const archived = archivedFindings.filter(record=>match(record,id));
    const name = isSource ? item.repository : item.name;
    document.title = `${name} · Oncofolio`;
    const versions = isSource ? sourceVersions.filter(source=>source.id===id) : [];
    const reviewerEvents = assessments.filter(event=>event.assessor.id===id);
    const roles = isSource ? [] : [...new Set([...attached,...archived].flatMap(record => record.contributors
      .filter(author => author.id === id).flatMap(author => author.roles)).concat(reviewerEvents.flatMap(event => event.assessor.roles)))];
    show(`${breadcrumb(kind,name)}${pageHead(isSource?'Source directory':'Contributors',name,isSource?`${plural(versions.length,'manifest version')} · ${plural(attached.length,'active finding')}`:`${item.kind[0].toUpperCase()+item.kind.slice(1)} contributor · ${plural(attached.length,'active finding')}`)}
      ${isSource ? versions.map(sourceDetails).join('') : `<section class="detail-section compact"><h2>Attribution</h2>${dataList([['Contribution roles',esc(roles.join(', '))],['Declared conflicts',esc(item.conflicts)]])}</section>`}
      <section class="directory-findings"><h2>Findings</h2><div class="cards" id="directory-results"></div></section>
      ${archived.length ? `<section class="detail-section compact"><h2>Archived finding versions</h2><ul>${archived.map(record => `<li>${listLink(findingURL(record.id,record.version),`${record.title} · v${record.version}`)}</li>`).join('')}</ul></section>` : ''}
      ${!isSource && reviewerEvents.length ? `<section class="detail-section compact"><h2>Assessments</h2><ul>${reviewerEvents.map(event=>`<li>${listLink(`${findingURL(event.findingId,event.version)}#assessments`,`${idLabel(event.findingId)} v${event.version} · ${event.dimension}`)} ${badge(event.state,stateTone(event.state))}</li>`).join('')}</ul></section>`:''}`);
    renderCards(document.querySelector('#directory-results'),attached,'No active findings for this entry.');
    return;
  }
  document.title = `${isSource ? 'Sources' : 'Contributors'} · Oncofolio`;
  show(`${pageHead('Registry directory',isSource?'Data sources':'Contributors',isSource?'Browse the source manifests behind findings. Each entry documents its release, underlying study, access and reuse terms.':'Find the people, organizations and agents credited for findings, reproductions, evidence curation and review.')}
    <div class="directory-grid">${items.sort((a,b)=>(a.repository??a.name).localeCompare(b.repository??b.name)).map(item=>{
      const count = findings.filter(record=>match(record,item.id)).length;
      return `<a class="directory-card" href="${isSource?sourceURL(item.id):contributorURL(item.id)}"><div class="section-line"><span class="eyebrow">${esc(isSource ? item.accession : item.kind)}</span>${badge(plural(count,'finding'))}</div><h2>${esc(item.repository??item.name)}</h2><p>${esc(item.title??item.roles.join(' · '))}</p>${isSource ? `<span class="mono meta">${esc(item.studyId)} · ${esc(item.access)}${item.relationship==='mirror'?' · mirror':''}</span>` : ''}</a>`;
    }).join('')}</div>`);
}

async function activity() {
  const { events } = await get('/v1/activity');
  document.title = 'Activity · Oncofolio';
  show(pageHead('Registry activity','Activity','Recent revisions, independent assessments and linked follow-ups from the registry.') + `<div class="activity-list">${events.map(event=>`<article class="activity-event"><time datetime="${esc(event.date)}">${formatDate(event.date)}</time><div><div class="card-kicker">${badge(event.state,stateTone(event.state))} <span class="mono meta">${esc(idLabel(event.id))} / v${event.version} · ${esc(event.actor)}</span></div><h2>${listLink(findingURL(event.id,event.version),event.title)}</h2><p>${esc(event.summary)}</p></div></article>`).join('')}</div>`);
}

function about() {
  document.title = 'About · Oncofolio';
  show(pageHead('About the registry','Evidence that can be inspected','Oncofolio records cancer research claims, the materials that support them, and the work that changes how they should be understood.') + `<div class="content-grid"><div>
    ${detailSection('workflow','A versioned research record','<p>Each finding preserves a bounded claim, cancer context, methods, sources, uncertainty and contributor roles. Any relevant source can enter through a generic manifest. Reproductions, challenges and extensions cite an exact assertion and version.</p><p>Corrections append a version. Existing assessments remain with the material the reviewer examined.</p>')}
    ${detailSection('coverage','What has been checked','<p>General checks cover the record format, source metadata, version links and retained artifact receipts. Exact study IDs flag possible shared provenance. Specialist review and independent execution are reported as scoped events.</p><p>Published is a workflow state. Scientific assessments can be supported, mixed, challenged, unavailable or pending for each evidence dimension.</p>')}
    ${detailSection('contributing','Contribute a finding','<p>Use your own dataset and research environment. You can prepare a bundle in the browser or follow the protocol from your agent. The Git registry preserves the canonical record and the review history.</p><a class="button primary" href="/submit">Prepare a finding bundle</a>')}
    ${detailSection('faq','FAQ','<details><summary>Which datasets can I use?</summary><p>Any cancer-relevant dataset with traceable provenance and terms. Describe unknown sources with a generic manifest.</p></details><details><summary>Can I publish an exploratory or null result?</summary><p>Yes. State the origin, the claim’s scope, the uncertainty and which checks have been performed.</p></details><details><summary>How do I correct a finding?</summary><p>Append a new version with a correction note. Source receipts and review events remain available in the version history.</p></details><details><summary>Can a mirror count as independent evidence?</summary><p>A mirror shares its underlying study. An assessment can claim dataset independence only when the evidence and provenance support it.</p></details>')}
    </div><aside class="side-panel"><h2>Registry resources</h2><nav aria-label="About resources"><a href="/sources">Data sources</a><a href="/contributors">Contributors</a><a href="/submit.txt">Agent protocol</a><a href="/v1/schemas">Schemas and profiles</a><a href="/v1/findings">Read API</a></nav></aside></div>`);
}

async function submit() {
  const id = query.get('finding');
  const version = query.get('v');
  const assertionId = query.get('assertion');
  const following = id !== null || version !== null || assertionId !== null;
  if (following && (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(id ?? '') || !/^[1-9]\d{0,3}$/.test(version ?? ''))) {
    throw new Error('This follow-up link needs a valid finding ID and version. Open the finding to prepare a new follow-up.');
  }
  const [example, { finding: schema }, reference] = await Promise.all([
    get('/v1/example'), get('/v1/schemas'), following ? get(`/v1/findings/${id}/versions/${version}`) : null,
  ]);
  const assertion = assertionId === null ? reference?.assertions[0] : reference?.assertions.find(item => item.id === assertionId);
  if (following && !assertion) throw new Error('The requested assertion is absent from this finding version. Open the finding to choose an assertion.');
  const starter = {
    ...example,
    id: 'your-finding-id', createdAt: new Date().toISOString(), state: 'Draft',
    ...(reference ? { type:'Extension', origin:'Extension', relationships:[{ type:'extends', findingId:reference.id, version:reference.version, assertionId:assertion.id, note:'Describe which aspect of this assertion you examined.' }] } : {}),
    artifacts:[],
  };
  const serialized = JSON.stringify(starter,null,2);
  document.title = `${reference ? 'Prepare a follow-up' : 'Submit a finding'} · Oncofolio`;
  show(`${breadcrumb('',reference?'Prepare a follow-up':'Submit a finding')}${pageHead('Submission workspace',reference?'Prepare a follow-up':'Submit a finding','Edit and validate a JSON bundle for the Git registry. Validation runs locally. Download the bundle to save it.')}
    ${reference?`<p class="notice">Following version ${reference.version} of ${listLink(findingURL(reference.id,reference.version),reference.title)} · ${esc(assertion.statement)}</p>`:''}
    <div class="content-grid submit-layout"><section class="editor-panel"><div class="editor-head"><label for="bundle">Finding bundle <span class="tag">JSON</span></label><div><button class="button" id="reset-bundle" type="button">Load example</button></div></div><textarea id="bundle" rows="23" spellcheck="false" autocapitalize="off" autocomplete="off" aria-describedby="draft-note">${esc(serialized)}</textarea><div class="editor-actions"><button class="button primary" id="validate" type="button">Validate metadata</button><button class="button" id="download" type="button" disabled>Download bundle</button><span id="draft-note" class="small muted">Example values are synthetic.</span></div><div class="validation-result" id="validation-result" aria-live="polite" hidden></div></section>
    <aside><div class="side-panel"><h2>Submission protocol</h2><ol class="steps"><li>Enter the claim, sources, contributors and evidence. Give the draft its own ID.</li><li>Validate the metadata and review related records.</li><li>Fork the repository. Use the local CLI to register any retained files, append the bundle, and prepare a pull request.</li></ol><nav aria-label="Submission resources"><a href="https://github.com/Paureel/oncofolio/fork">Fork on GitHub</a><a href="/submit.txt">Read agent instructions</a><a href="/v1/schemas/finding.json">Finding schema</a><a href="/v1/schemas/assessment.json">Assessment schema</a></nav><button class="button" id="copy-prompt" type="button">${icon('copy')} Copy agent prompt</button></div>
    ${reference?`<div class="side-panel"><h2>Assertion to address</h2><label class="field">Assertion<select id="assertion">${reference.assertions.map(item=>`<option value="${esc(item.id)}" ${item.id===assertion.id?'selected':''}>${esc(item.id)}</option>`).join('')}</select></label><p class="small muted">Edit the relationship type in the bundle for a challenge, reproduction or support.</p></div>`:''}</aside></div>`);
  const area = document.querySelector('#bundle');
  const download = document.querySelector('#download');
  const validate = document.querySelector('#validate');
  const outcome = document.querySelector('#validation-result');
  let validBundle;
  let attempt = 0;
  function invalidate() { attempt++; download.disabled = true; validBundle = undefined; outcome.hidden = true; validate.disabled = false; }
  area.oninput = invalidate;
  document.querySelector('#reset-bundle').onclick = () => { area.value = serialized; invalidate(); const control = document.querySelector('#assertion'); if(control) control.value = assertion.id; };
  document.querySelector('#assertion')?.addEventListener('change', event => {
    try {
      const bundle = JSON.parse(area.value);
      const relation = bundle.relationships.find(link=>link.findingId===id && link.version===Number(version));
      relation.assertionId = event.target.value;
      area.value = JSON.stringify(bundle,null,2);
      invalidate();
    } catch { invalidate(); outcome.hidden = false; outcome.textContent = 'Restore a valid relationship in the JSON before changing the assertion.'; }
  });
  bindCopy(document.querySelector('#copy-prompt'), prompt);
  validate.onclick = async () => {
    invalidate();
    const token = attempt;
    validate.disabled = true;
    outcome.hidden = false;
    outcome.textContent = 'Checking metadata…';
    try {
      const bundle = JSON.parse(area.value);
      if (bundle?.id === starter.id) throw new Error('Replace your-finding-id with a unique ID for your contribution.');
      if (!schema.properties.state.enum.includes(bundle?.state)) throw new Error('Choose a workflow state from the finding schema.');
      const response = await fetch('/v1/validate', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(bundle) });
      const detail = await response.json();
      if (attempt !== token) return;
      if (detail.valid) {
        validBundle = bundle;
        download.disabled = false;
        outcome.innerHTML = `<strong class="tone-positive">Metadata checks passed.</strong><p>${esc(detail.integrity)}</p>${detail.related.length?`<h3>Related records</h3><ul>${detail.related.map(item=>`<li>${listLink(findingURL(item.id),item.title)} · ${esc(item.matches.join(', '))}</li>`).join('')}</ul>`:''}`;
      } else {
        const errors = detail.errors ?? [detail.error];
        outcome.innerHTML = `<strong class="tone-negative">Review the bundle fields</strong><ul>${errors.map(error=>`<li>${esc(error)}</li>`).join('')}</ul>`;
      }
    } catch (error) {
      if (attempt === token) outcome.textContent = error.message;
    } finally { if (attempt === token) validate.disabled = false; }
  };
  download.onclick = () => { if (validBundle) downloadJSON(validBundle); };
}

async function review(id, version) {
  const [record, { assessment: schema }] = await Promise.all([get(`/v1/findings/${id}/versions/${version}`),get('/v1/schemas')]);
  const choices = values => values.map(value=>`<option value="${esc(value)}">${esc(value)}</option>`).join('');
  document.title = `Prepare an assessment · Oncofolio`;
  show(`${breadcrumb('', 'Prepare an assessment')}${pageHead('Reviewer workspace','Prepare an assessment',`Record a scoped assessment of ${idLabel(id)} version ${version}. A registry maintainer reviews and appends the event.`)}
    <div class="content-grid"><form id="review-form" class="side-panel review-form"><div class="review-fields">
      <label class="field">Assertion<select name="assertion">${choices(record.assertions.map(assertion=>assertion.id))}</select></label>
      <label class="field">Evidence dimension<select name="dimension">${choices(schema.properties.dimension.enum)}</select></label>
      <label class="field">Assessment state<select name="state">${choices(schema.properties.state.enum)}</select></label>
      <label class="field">Assessment ID<input name="id" required pattern="[a-z0-9][a-z0-9\\-]{1,63}" placeholder="margin-context-review"></label>
      <label class="field">Reviewer name<input name="name" required maxlength="100"></label>
      <label class="field">Reviewer ID<input name="reviewer" required pattern="[a-z0-9][a-z0-9\\-]{1,63}"></label>
      <label class="field">Reviewer type<select name="kind">${choices(['human','agent','organization'])}</select></label>
      <label class="field">Review method and version<input name="validator" required maxlength="140"></label>
      <label class="field full-field">Declared conflicts<input name="conflicts" required maxlength="500"></label>
      <label class="field full-field">Scope of review<textarea name="scope" rows="2" required maxlength="1000"></textarea></label>
      <label class="field full-field">Evidence and reasoning<textarea name="basis" rows="3" required maxlength="3500"></textarea></label>
      <fieldset class="full-field"><legend>Independence claimed</legend>${['analyst','dataset','method','experimental system'].map(value=>`<label class="check-label"><input type="checkbox" name="independence" value="${value}">${value}</label>`).join('')}</fieldset>
      ${record.artifacts.length ? `<fieldset class="full-field"><legend>Examined evidence receipts</legend>${record.artifacts.map(artifact=>`<label class="check-label"><input type="checkbox" name="receipt" value="${artifact.sha256}">${esc(artifact.name)}</label>`).join('')}</fieldset>`:''}
    </div><div class="editor-actions"><button class="button primary" type="submit">Validate assessment</button><button class="button" id="download-review" type="button" disabled>Download event</button></div><div class="validation-result" role="status" id="review-status" hidden></div></form>
    <aside><div class="side-panel"><h2>${listLink(findingURL(id,version),record.title)}</h2><p>${esc(record.claim)}</p>${record.synthetic ? '<p class="notice">Synthetic example record</p>' : ''}<div class="assertions">${record.assertions.map(assertion=>`<div><code>${esc(assertion.id)}</code><p>${esc(assertion.statement)}</p></div>`).join('')}</div></div><div class="side-panel"><h2>Review history</h2>${record.assessments.length ? `<ul>${record.assessments.map(event=>`<li>${esc(event.dimension)} ${badge(event.state,stateTone(event.state))}</li>`).join('')}</ul>`:'<p class="muted small">No earlier events for this version.</p>'}<a href="${findingURL(id,version)}#assessments">View evidence checks and history</a></div></aside></div>`);
  const form = document.querySelector('#review-form');
  const download = document.querySelector('#download-review');
  const outcome = document.querySelector('#review-status');
  let revision = 0;
  let recorded;
  form.oninput = () => { revision++; recorded = undefined; download.disabled = true; outcome.hidden = true; };
  form.onsubmit = async event => {
    event.preventDefault();
    const token = ++revision;
    recorded = undefined;
    download.disabled = true;
    const fields = new FormData(form);
    const field = name => fields.get(name).trim();
    const draft = { schemaVersion:1,id:field('id'),findingId:record.id,version:record.version,assertionId:field('assertion'),dimension:field('dimension'),state:field('state'),assessor:{id:field('reviewer'),name:field('name'),kind:field('kind'),roles:['Reviewer'],conflicts:field('conflicts')},assessedAt:new Date().toISOString(),basis:field('basis'),scope:field('scope'),evidenceHashes:fields.getAll('receipt'),independence:fields.getAll('independence'),validator:field('validator'),synthetic:record.synthetic };
    outcome.hidden = false;
    outcome.textContent = 'Checking assessment…';
    try {
      const response = await fetch('/v1/validate-assessment',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(draft)});
      const result = await response.json();
      if (token !== revision) return;
      if (result.valid) {
        recorded = draft;
        download.disabled = false;
        outcome.textContent = `Assessment metadata checks passed. ${result.integrity}`;
      } else outcome.textContent = (result.errors ?? [result.error]).join(' ');
    } catch (error) { if (token===revision) outcome.textContent = error.message; }
  };
  download.onclick = () => { if(recorded) downloadJSON(recorded); };
}

const topCopy = document.querySelector('#top-copy');
topCopy.innerHTML = `${icon('copy',14)} Copy prompt`;
bindCopy(topCopy, prompt);

try {
  const segments = pathname.split('/').filter(Boolean);
  const nav = ['sources','contributors','about','activity','submit'].includes(segments[0]) ? segments[0] : !segments.length || segments[0] === 'findings' ? 'index' : '';
  if (nav) document.querySelector(`[data-nav="${nav}"]`)?.setAttribute('aria-current','page');
  if (pathname === '/') await home();
  else if (segments[0] === 'findings') await finding(segments[1],segments[2]?.slice(1));
  else if (['contributors','sources'].includes(segments[0])) await directory(segments[0],segments[1]);
  else if (segments[0] === 'review') await review(segments[1], segments[2].slice(1));
  else if (pathname === '/about') about();
  else if (pathname === '/legal') document.querySelector('.foot-legal').setAttribute('aria-current', 'page');
  else if (pathname === '/activity') await activity();
  else if (pathname === '/submit') await submit();
  else throw new Error('Page not found.');
} catch (error) {
  show(`${pageHead('Oncofolio','Registry page unavailable',error.message)}<a class="button" href="/">Return to the index</a>`);
}

if (location.hash) {
  let section = location.hash.slice(1);
  try { section = decodeURIComponent(section); } catch { /* Leave malformed fragments unchanged. */ }
  document.getElementById(section)?.scrollIntoView();
}
