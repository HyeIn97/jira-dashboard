const SCOPES = {
  open: 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC',
  all: 'assignee = currentUser() ORDER BY updated DESC',
  recent: 'assignee = currentUser() AND updated >= -30d ORDER BY updated DESC',
};
const SCOPE_LABEL = { open: '미완료 이슈', all: '전체 이슈', recent: '최근 30일 업데이트된 이슈', custom: 'JQL 결과' };
const PRIORITY_ORDER = ['Highest', 'High', 'Medium', 'Low', 'Lowest'];
const CATEGORY_LABEL = { new: '할 일', indeterminate: '진행 중', done: '완료' };

const state = {
  issues: [],
  baseUrl: '',
  view: localStorage.getItem('view') || 'list',
  quick: '', // 요약 탭 빠른 필터: '', 'news', 'progress', 'soon', 'over'
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(path, body) {
  const res = await fetch(path, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ---------- 날짜 ----------
const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
function daysUntil(dateStr) {
  if (!dateStr) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  return Math.round((new Date(y, m - 1, d) - today()) / 86400000);
}
function dueClass(i) {
  if (i.statusCategory === 'done') return '';
  const n = daysUntil(i.duedate);
  if (n === null) return '';
  if (n < 0) return 'over';
  if (n <= 3) return 'soon';
  return '';
}
function dueText(i) {
  if (!i.duedate) return '';
  const n = daysUntil(i.duedate);
  if (i.statusCategory !== 'done') {
    if (n < 0) return `${-n}일 지남`;
    if (n === 0) return '오늘 마감';
    if (n <= 3) return `D-${n}`;
  }
  const [, m, d] = i.duedate.split('-').map(Number);
  return `${m}월 ${d}일`;
}
function relTime(iso) {
  const diff = (Date.now() - new Date(iso)) / 1000;
  if (diff < 60) return '방금';
  if (diff < 3600) return `${Math.floor(diff / 60)}분 전`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}시간 전`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)}일 전`;
  return iso.slice(0, 10);
}

// ---------- 로드 ----------
function currentJql() {
  const scope = $('scope').value;
  return scope === 'custom' ? $('jql').value.trim() : SCOPES[scope];
}

let loadSeq = 0;      // 가장 최근 요청만 화면에 반영
let loadedJql = '';   // 마지막으로 실행한 JQL (입력만 하고 실행하지 않은 JQL은 자동 새로고침에 쓰지 않음)
let lastLoadAt = 0;

async function load() {
  detailCache.clear();
  const jql = currentJql();
  if (!jql) return;
  const seq = ++loadSeq;
  loadedJql = jql;
  lastLoadAt = Date.now();
  $('content').innerHTML = '<p class="msg">불러오는 중…</p>';
  loadNews();
  try {
    const data = await api('/api/issues?jql=' + encodeURIComponent(jql));
    if (seq !== loadSeq) return;
    state.issues = data.issues;
    fillFilters();
    render();
  } catch (e) {
    if (seq !== loadSeq) return;
    $('content').innerHTML = `<p class="msg error">불러오기 실패: ${esc(e.message)}</p>`;
    $('stats').innerHTML = '';
  }
}

// 다른 탭이나 앱에 있다가 돌아오면 화면을 비우지 않고 조용히 목록만 갱신
const AUTO_REFRESH_MS = 60 * 1000; // 마지막 조회 후 이 시간이 지났을 때만
async function autoRefresh() {
  if (document.hidden || !loadedJql || Date.now() - lastLoadAt < AUTO_REFRESH_MS) return;
  const seq = ++loadSeq;
  lastLoadAt = Date.now();
  loadSummary();
  loadNews();
  try {
    const data = await api('/api/issues?jql=' + encodeURIComponent(loadedJql));
    if (seq !== loadSeq) return;
    // 조회하는 사이 여기서 상태를 바꾼 이슈는 더 최신인 화면 쪽 값을 유지
    const shown = new Map(state.issues.map((i) => [i.key, i]));
    state.issues = data.issues.map((i) => {
      const cur = shown.get(i.key);
      return cur && Date.parse(cur.updated) > Date.parse(i.updated) ? cur : i;
    });
    detailCache.clear();
    fillFilters();
    render();
  } catch {
    if (seq === loadSeq && state.issues.length) {
      $('subtitle').textContent = `${subtitleText()} · 자동 새로고침 실패`;
    }
  }
}

function fillSelect(sel, values) {
  const prev = sel.value;
  sel.innerHTML = '<option value="">전체</option>' + values.map((v) => `<option>${esc(v)}</option>`).join('');
  sel.value = values.includes(prev) ? prev : '';
}
// 작업 폴더에 연결된 Jira 프로젝트의 이슈만 (연결이 없거나 "전체 보기"면 모두)
function scopedIssues() {
  const projects = window.scopeProjects?.();
  return projects ? state.issues.filter((i) => projects.includes(i.project)) : state.issues;
}
function subtitleText() {
  const n = scopedIssues().length, all = state.issues.length;
  return `${SCOPE_LABEL[$('scope').value]} ${n}건${window.scopeProjects?.() ? ` (전체 ${all}건 중 ${window.scopeProjects().join(', ')})` : ''}`;
}

function fillFilters() {
  const issues = scopedIssues();
  const uniq = (f) => [...new Set(issues.map(f).filter(Boolean))];
  fillSelect($('fProject'), uniq((i) => i.project).sort());
  fillSelect($('fStatus'), uniq((i) => i.status).sort());
  fillSelect($('fPriority'), uniq((i) => i.priority).sort((a, b) => prioRank(a) - prioRank(b)));
}
const prioRank = (p) => { const i = PRIORITY_ORDER.indexOf(p); return i === -1 ? 99 : i; };

// ---------- 필터 / 정렬 ----------
function filtered() {
  const q = $('search').value.trim().toLowerCase();
  const p = $('fProject').value, s = $('fStatus').value, pr = $('fPriority').value;
  let list = scopedIssues().filter((i) =>
    (!q || i.key.toLowerCase().includes(q) || i.summary.toLowerCase().includes(q) || (i.reporter || '').toLowerCase().includes(q) || (i.assignee || '').toLowerCase().includes(q)) &&
    (!p || i.project === p) && (!s || i.status === s) && (!pr || i.priority === pr));

  if (state.quick === 'news') list = list.filter((i) => hasNews(i) || news.hold.has(i.key));
  if (state.quick === 'over') list = list.filter((i) => dueClass(i) === 'over');
  if (state.quick === 'soon') list = list.filter((i) => dueClass(i) === 'soon');
  if (state.quick === 'progress') list = list.filter((i) => i.statusCategory === 'indeterminate');

  const cmp = {
    updated: (a, b) => b.updated.localeCompare(a.updated),
    created: (a, b) => b.created.localeCompare(a.created),
    duedate: (a, b) => (a.duedate || '9999').localeCompare(b.duedate || '9999'),
    priority: (a, b) => prioRank(a.priority) - prioRank(b.priority) || b.updated.localeCompare(a.updated),
  }[$('sort').value];
  return list.sort(cmp);
}

// ---------- 빈 화면 ----------
const EMPTY_ICONS = {
  doc: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
};
function emptyState({ icon = 'doc', title, desc = '', action = '', size = '' }) {
  return `<div class="empty-state ${size}">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${EMPTY_ICONS[icon]}</svg>
    <div class="es-title">${title}</div>
    ${desc ? `<div class="es-desc">${desc}</div>` : ''}
    ${action}
  </div>`;
}
const hasActiveFilter = () =>
  !!($('search').value.trim() || $('fProject').value || $('fStatus').value || $('fPriority').value || state.quick);

function resetFilters() {
  $('search').value = '';
  ['fProject', 'fStatus', 'fPriority'].forEach((id) => { $(id).value = ''; });
  state.quick = '';
  render();
}

// ---------- 렌더 ----------
function render() {
  renderStats();
  $('subtitle').textContent = subtitleText();
  const list = filtered();
  if (!list.length) {
    $('content').innerHTML = !state.issues.length
      ? emptyState({ icon: 'check', title: '담당 이슈가 없어요', desc: '지금 조회 범위에 해당하는 이슈가 없어요.<br>범위를 바꾸면 완료된 이슈도 볼 수 있어요.' })
      : !scopedIssues().length
        ? emptyState({
            icon: 'check', title: '이 폴더에 연결된 프로젝트의 이슈가 없어요', desc: '다른 프로젝트의 이슈는 전체 보기에서 볼 수 있어요.',
            action: '<button class="btn small" data-act="showAllProjects">전체 보기</button>',
          })
      : state.quick === 'news' && !news.error && !scopedIssues().some(hasNews)
        ? emptyState({ icon: 'chat', title: '새 소식이 없어요', desc: '다른 사람이 댓글을 달거나 상태를 바꾸면 여기에 모여요.' })
      : emptyState({
          icon: 'search', title: '조건에 맞는 이슈가 없어요', desc: '검색어나 필터를 바꿔 보세요.',
          action: hasActiveFilter() ? '<button class="btn small" data-act="resetFilters">필터 초기화</button>' : '',
        });
    return;
  }
  $('content').innerHTML = state.view === 'board' ? renderBoard(list) : renderList(list);
}

function renderStats() {
  const all = scopedIssues();
  const tabs = [
    { id: '', label: '전체', n: all.length },
    { id: 'news', label: '새 소식', n: news.error ? '!' : all.filter(hasNews).length, cls: 'new', tip: news.error && `새 소식을 불러오지 못했어요: ${news.error}` },
    { id: 'progress', label: '진행 중', n: all.filter((i) => i.statusCategory === 'indeterminate').length },
    { id: 'soon', label: '마감 임박', n: all.filter((i) => dueClass(i) === 'soon').length, cls: 'soon' },
    { id: 'over', label: '마감 초과', n: all.filter((i) => dueClass(i) === 'over').length, cls: 'warn' },
  ];
  $('stats').innerHTML = tabs.map((t) => `
    <button class="tab ${t.n ? t.cls || '' : ''} ${state.quick === t.id ? 'active' : ''}" data-quick="${t.id}" title="${esc(t.tip || '')}">
      ${t.label}<span class="n">${t.n}</span>
    </button>`).join('') + (state.quick === 'news' && all.some(hasNews) ? '<button class="sm-link" data-act="readAll">모두 읽음</button>' : '');
}

const statusEl = (i) => `<span class="status ${esc(i.statusCategory)}" title="${esc(i.status)}"><span class="st-text">${esc(i.status)}</span></span>`;
const icon = (url, alt) => url ? `<img src="${esc(url)}" alt="${esc(alt)}" title="${esc(alt)}" />` : '';
const personEl = (name, avatar, role) => `<span class="reporter">${avatar ? `<img class="avatar" src="${esc(avatar)}" alt="" />` : ''}${esc(name)} ${role}</span>`;
const reporterEl = (i) => personEl(i.reporter, i.reporterAvatar, '작성');
const assigneeEl = (i) => (i.assignee ? personEl(i.assignee, i.assigneeAvatar, '담당') : '<span class="reporter">담당자 없음</span>');
const dueEl = (i) => `<span class="due ${dueClass(i)}">${esc(dueText(i))}</span>`;

const personCol = (name, avatar, cls = '') => `<span class="who ${cls}" title="${esc(name || '')}">${avatar ? `<img class="avatar" src="${esc(avatar)}" alt="" />` : ''}<span>${esc(name || '-')}</span></span>`;

function renderList(list) {
  return `<div class="list">
    <div class="list-head"><div class="main">이슈</div><div class="side">
      <span class="who rep">작성자</span><span class="who">담당자</span><span class="prio"></span><span class="st-col">상태</span><span class="due">마감</span>
    </div></div>${list.map((i) => `
    <div class="item ${hasNews(i) ? 'has-news' : ''}" data-key="${esc(i.key)}">
      <div class="main">
        <div class="title">${esc(i.summary)}</div>
        <div class="meta">
          ${icon(i.typeIcon, i.type)}<span class="key">${esc(i.key)}</span>
          ${i.parent ? `<span>· ${esc(i.parent.summary || i.parent.key)}</span>` : ''}
          <span>· ${relTime(i.updated)} 업데이트</span>
          ${newsEl(i)}
        </div>
      </div>
      <div class="side">
        ${personCol(i.reporter, i.reporterAvatar, 'rep')}
        ${personCol(i.assignee, i.assigneeAvatar)}
        <span class="prio">${icon(i.priorityIcon, i.priority)}</span>
        <span class="st-col">${statusEl(i)}</span>
        ${dueEl(i)}
      </div>
    </div>`).join('')}</div>`;
}

function renderBoard(list) {
  const cats = ['new', 'indeterminate', 'done'].filter((c) => c !== 'done' || list.some((i) => i.statusCategory === 'done'));
  return `<div class="board">${cats.map((c) => {
    const items = list.filter((i) => i.statusCategory === c);
    return `<div class="col"><h3>${CATEGORY_LABEL[c]}<span class="n">${items.length}</span></h3>${items.length ? '' : '<div class="col-empty">이슈 없음</div>'}${items.map((i) => `
      <div class="card ${hasNews(i) ? 'has-news' : ''}" data-key="${esc(i.key)}">
        <div class="title">${esc(i.summary)}</div>
        <div class="meta reporter-line">${i.reporter ? `${reporterEl(i)}<span>·</span>` : ''}${assigneeEl(i)}</div>
        ${hasNews(i) ? `<div class="meta reporter-line">${newsEl(i)}</div>` : ''}
        <div class="foot">
          <span class="meta">${icon(i.typeIcon, i.type)}<span class="key">${esc(i.key)}</span>${icon(i.priorityIcon, i.priority)}</span>
          ${dueEl(i)}
        </div>
      </div>`).join('')}</div>`;
  }).join('')}</div>`;
}

// ---------- 상세 ----------
// 상세 창 안에서 다른 이슈로 이동한 경로. 창을 닫으면 비움
let detailTrail = [];    // [{ key, title, scroll }]
let detailScroll = null; // 뒤로 갔을 때 되돌릴 본문 스크롤 위치

function renderBack() {
  const prev = detailTrail.at(-1);
  $('dBack').classList.toggle('hidden', !prev);
  if (!prev) return;
  const label = `뒤로: ${prev.key} ${prev.title || ''}`.trim();
  $('dBack').title = label;
  $('dBack').setAttribute('aria-label', label);
}
function backDetail() {
  const prev = detailTrail.pop();
  if (prev) openDetail(prev.key, prev.scroll);
}

function closeDetail() {
  openKey = null;
  detailTrail = [];
  window.onDetailClose?.();
  $('drawer').classList.add('hidden');
  $('backdrop').classList.add('hidden');
  document.documentElement.classList.remove('drawer-open');
}

// backTo: 뒤로 가기로 열 때 되돌릴 스크롤 위치 (그 외에는 지금 보던 이슈를 경로에 쌓음)
async function openDetail(key, backTo) {
  if (backTo === undefined && openKey && openKey !== key) {
    detailTrail.push({ key: openKey, title: $('dTitle').textContent, scroll: $('dBody').contentDocument?.documentElement?.scrollTop || 0 });
  }
  detailScroll = backTo ? { key, top: backTo } : null;
  openKey = key;
  renderBack();
  const issue = state.issues.find((i) => i.key === key);
  $('drawer').classList.remove('hidden');
  $('backdrop').classList.remove('hidden');
  document.documentElement.classList.add('drawer-open'); // 상세 창이 열린 동안 뒤 목록은 스크롤되지 않게
  $('dKey').textContent = `${key} ↗`;
  $('dKey').href = `${state.baseUrl}/browse/${encodeURIComponent(key)}`;
  $('dTitle').textContent = issue?.summary || '';
  $('dMeta').innerHTML = issue ? [
    `<span class="picker">
      <button class="status-btn" id="dStatusBtn" title="상태 변경">${statusEl(issue)}<span class="caret">▾</span></button>
      <div class="menu hidden" id="dMenu"></div>
    </span>`,
    issue.priority && `<span>${icon(issue.priorityIcon, issue.priority)} ${esc(issue.priority)}</span>`,
    issue.duedate && `<span>마감 ${esc(issue.duedate)}</span>`,
    `<span>${esc(issue.projectName)}</span>`,
    issue.reporter && `<span>${reporterEl(issue)}</span>`,
    `<span>${assigneeEl(issue)}</span>`,
  ].filter(Boolean).join('') : '';
  window.onDetailOpen?.(key);
  loadDetailBody(key);
}

// ---------- 상세 본문: 캐시 + 미리 불러오기 ----------
const DETAIL_TTL = 2 * 60 * 1000;
const detailCache = new Map(); // key → { at, promise }

function fetchDetail(key, force = false) {
  const hit = detailCache.get(key);
  if (!force && hit && Date.now() - hit.at < DETAIL_TTL) return hit.promise;
  const promise = api('/api/issues/' + encodeURIComponent(key));
  detailCache.set(key, { at: Date.now(), promise });
  promise.catch(() => detailCache.delete(key)); // 실패는 캐시하지 않음
  return promise;
}

function showBodyState(html) {
  $('dBody').classList.add('hidden');
  $('dBodyState').classList.remove('hidden');
  $('dBodyState').innerHTML = html;
}

async function loadDetailBody(key, force = false) {
  showBodyState(''); // 이전 이슈 내용이 잠깐이라도 보이지 않게 비워 둠
  // 0.2초 안에 오면 로딩 화면 없이 바로 표시 (깜빡임 방지)
  const skeletonTimer = setTimeout(() => {
    if (openKey === key) showBodyState(`<div class="skeleton">${'<div class="sk-line"></div>'.repeat(6)}</div>`);
  }, 200);
  const slowTimer = setTimeout(() => {
    if (openKey === key && !$('dBodyState').classList.contains('hidden')) {
      $('dBodyState').insertAdjacentHTML('beforeend', '<p class="sk-slow">Jira 응답이 늦어지고 있어요…</p>');
    }
  }, 5000);
  try {
    const d = await fetchDetail(key, force);
    if (openKey !== key) return; // 그 사이 다른 이슈를 열었으면 무시
    renderDetailBody(d);
    markSeen(d.key, d.updated);
  } catch (e) {
    if (openKey !== key) return;
    showBodyState(emptyState({
      icon: 'doc', title: '내용을 불러오지 못했어요', desc: esc(e.message),
      action: '<button class="btn small" data-act="retryDetail">다시 시도</button>',
    }));
  } finally {
    clearTimeout(skeletonTimer);
    clearTimeout(slowTimer);
  }
}

// Safari는 같은 iframe의 srcdoc을 다시 바꾸면 갱신이 안 될 때가 있어서 매번 새 iframe으로 교체
function setDetailFrame(html) {
  const old = $('dBody');
  const frame = document.createElement('iframe');
  frame.id = 'dBody';
  // allow-scripts 가 없으므로 Jira HTML 안의 스크립트는 실행되지 않음.
  // allow-same-origin 은 이 페이지가 iframe 안의 이미지 클릭을 감지하기 위해 필요
  frame.setAttribute('sandbox', 'allow-same-origin allow-popups allow-popups-to-escape-sandbox');
  const back = detailScroll?.key === openKey ? detailScroll : null;
  detailScroll = null;
  let wired = false;
  let restored = 0;
  // load 는 첨부 이미지를 다 받은 뒤라 늦음. 본문이 준비되면 바로 클릭을 연결
  const wire = () => {
    const doc = frame.contentDocument;
    if (wired || !doc) return;
    wired = true;
    if (back) { doc.documentElement.scrollTop = back.top; restored = doc.documentElement.scrollTop; }
    doc.addEventListener('click', (e) => {
      const rel = e.target.closest('[data-issue]');
      if (rel) { e.preventDefault(); openDetail(rel.dataset.issue); return; }
      const img = e.target.closest('img');
      if (!img || !img.src.includes('/api/attachments/')) return;
      e.preventDefault();
      const imgs = [...doc.querySelectorAll('img')].filter((i) => i.src.includes('/api/attachments/'));
      openLightbox(imgs.map((i) => ({ src: i.src, name: i.alt })), imgs.indexOf(img));
    });
    // iframe 안에서 누른 Esc도 처리
    doc.addEventListener('keydown', (e) => document.dispatchEvent(new KeyboardEvent('keydown', { key: e.key })));
  };
  const waitReady = () => {
    if (wired || $('dBody') !== frame) return;
    const doc = frame.contentDocument;
    if (doc?.URL === 'about:srcdoc' && doc.readyState !== 'loading') wire();
    else setTimeout(waitReady, 30);
  };
  frame.addEventListener('load', () => {
    wire();
    // 이미지가 들어오며 길이가 바뀌었으면 한 번 더 맞춤 (그 사이 직접 스크롤했으면 그대로 둠)
    const root = frame.contentDocument?.documentElement;
    if (back && root && Math.abs(root.scrollTop - restored) < 2) root.scrollTop = back.top;
  });
  frame.title = '이슈 상세';
  frame.srcdoc = html;
  old.replaceWith(frame);
  waitReady();
}

// 상위 / 하위 이슈: 누르면 그 이슈를 상세 창에서 엶
const relLink = (r) => `<a class="rel" href="${esc(state.baseUrl)}/browse/${encodeURIComponent(r.key)}" data-issue="${esc(r.key)}">
    <span class="rk">${esc(r.key)}</span><span class="rs" title="${esc(r.summary || '')}">${esc(r.summary || '')}</span>
    ${r.assignee !== undefined ? `<span class="ra">${esc(r.assignee || '담당자 없음')}</span>` : ''}
    <span class="stc"><span class="st ${esc(r.statusCategory)}" title="${esc(r.status || '')}">${esc(r.status || '')}</span></span></a>`;
const sec = (title, body, extra = '', cls = '') => `<section class="sec ${cls}"><h4>${title}${extra}</h4><div class="sec-in">${body}</div></section>`;
function relationsHtml(d) {
  const kids = d.children || [];
  const done = kids.filter((c) => c.statusCategory === 'done').length;
  return (d.parent ? sec(`상위 ${esc(d.parent.type || '이슈')}`, `<div class="rels">${relLink(d.parent)}</div>`, '', 'flush rel-sec') : '')
    + (kids.length ? sec('하위 이슈', `<div class="rels">${kids.map(relLink).join('')}</div>`, `<span class="n">${done} / ${kids.length} 완료</span>`, 'flush rel-sec') : '')
    + (d.children === null ? sec('하위 이슈', '<div class="empty-box">하위 이슈를 불러오지 못했어요</div>') : '');
}

function renderDetailBody(d) {
  $('dBodyState').classList.add('hidden');
  // 내 목록에 없는 이슈(상위/하위 이슈에서 이동한 경우)는 제목과 상태를 상세 응답으로 채움
  if (!state.issues.some((i) => i.key === d.key)) {
    $('dTitle').textContent = d.summary || '';
    $('dMeta').innerHTML = `${statusEl(d)}<span>${esc(d.projectName || '')}</span>${d.reporter ? `<span>${reporterEl(d)}</span>` : ''}<span>${assigneeEl(d)}</span><span class="hint">내 담당 목록에 없는 이슈</span>`;
  }
  const rel = relationsHtml(d);
  // 댓글: 프로필 사진 + 이름 · 시간 + 말풍선 본문
  const fullTime = (iso) => (iso ? new Date(iso).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' }) : '');
  const edited = (c) => c.updated && c.created && Date.parse(c.updated) - Date.parse(c.created) > 60 * 1000;
  const comments = d.comments.map((c) => `
      <div class="c">
        ${c.authorAvatar
          ? `<img class="av" src="${esc(c.authorAvatar)}" alt="" referrerpolicy="no-referrer">`
          : `<span class="av">${esc((c.author || '?').slice(0, 1))}</span>`}
        <div class="cm">
          <div class="ch"><b>${esc(c.author || '알 수 없음')}</b>
            <span title="${esc(fullTime(c.created))}">${esc(c.created ? relTime(c.created) : '')}</span>
            ${edited(c) ? `<span title="${esc(fullTime(c.updated))}">· 수정됨</span>` : ''}</div>
          <div class="cb">${c.bodyHtml}</div>
        </div>
      </div>`).join('');
  setDetailFrame(`<!DOCTYPE html><html><head><meta charset="utf-8">
    <base href="${location.origin}/" target="_blank"><style>
      html{overscroll-behavior:contain}
      body{font:14px/1.7 -apple-system,"Apple SD Gothic Neo",sans-serif;color:#27272a;padding:0 0 48px;margin:0}
      /* 섹션: 회색 배경 위 흰 카드 + 색 있는 제목 띠 */
            /* 섹션 사이: 얇은 디바이더 */
      .sec+.sec{border-top:1px solid #d4d4d8}
      h4{display:flex;align-items:center;gap:8px;margin:0;padding:18px 28px 4px;font-size:14px;font-weight:600;color:#18181b;letter-spacing:-.01em}
      h4 .n{margin-left:auto;font-weight:400;font-size:12px;color:#a1a1aa}
      .sec-in{padding:10px 28px 20px}
      .sec.flush .sec-in{padding:0 0 8px}
      .sec-in>:first-child{margin-top:0}.sec-in>:last-child{margin-bottom:0}
      img{max-width:100%;height:auto!important;min-width:min(100%,360px);border-radius:6px;border:1px solid #f0f0f2!important;cursor:zoom-in;vertical-align:top;margin:4px 0}
      a{color:#2563eb}
      pre{background:#f4f4f5;padding:12px;border-radius:8px;overflow:auto}
      table{border-collapse:collapse;margin:8px 0}td,th{border:1px solid #e4e4e7;padding:6px 10px;vertical-align:top}th{background:#f4f4f5}
      /* 상위 / 하위 이슈 */
      .rel{display:flex;align-items:center;gap:12px;padding:9px 12px;margin:0 16px;border-radius:8px;color:#27272a;text-decoration:none;font-size:13px}
      .rel:hover{background:#f4f4f5}
      .rel .rk{color:#71717a;font-family:ui-monospace,monospace;font-size:12px;flex-shrink:0;min-width:76px}
      .rel .rs{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .rel .ra{width:92px;color:#71717a;font-size:12px;flex-shrink:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .rel .stc{width:112px;flex-shrink:0;display:flex}
      .rel .st{font-size:11px;padding:1px 8px;border-radius:999px;background:#f4f4f5;color:#71717a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .rel .st.indeterminate{background:#eff6ff;color:#2563eb}.rel .st.done{background:#f0fdf4;color:#15803d}
      /* 댓글: 카드 안에서 줄로 구분 */
      .c{display:flex;gap:12px;align-items:flex-start;padding:10px 28px}
      .av{width:32px;height:32px;border-radius:50%;flex-shrink:0;object-fit:cover;background:#e4e4e7;color:#52525b;font-size:13px;font-weight:600;
        display:inline-flex;align-items:center;justify-content:center;border:0!important;min-width:0;margin:2px 0 0;cursor:default}
      .cm{flex:1;min-width:0}
      .ch{display:flex;align-items:baseline;gap:6px;font-size:12px;color:#a1a1aa;margin-bottom:4px}
      .ch b{color:#18181b;font-size:13px;font-weight:600}
      .cb{display:inline-block;max-width:100%;box-sizing:border-box;background:#f4f4f5;border-radius:4px 14px 14px 14px;padding:8px 14px;line-height:1.6}
      .cb>:first-child{margin-top:0}.cb>:last-child{margin-bottom:0}
      .cb p{margin:0 0 6px}
      .cb img{min-width:0;max-width:100%}
      .empty-box{color:#a1a1aa;font-size:13px}
      .empty-all{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;min-height:60vh;color:#a1a1aa}
      .empty-all svg{width:44px;height:44px;margin-bottom:14px;color:#d4d4d8}
      .empty-all b{color:#52525b;font-size:15px;font-weight:600;margin-bottom:4px}
      .empty-all span{font-size:13px}
    </style></head><body>
      ${rel}
      ${!d.sections.length && !d.comments.length && !rel
        ? `<div class="empty-all">
             <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${EMPTY_ICONS.doc}</svg>
             <b>작성된 내용이 없어요</b>
             <span>이 이슈에는 아직 설명과 댓글이 없어요.<br>Jira에서 내용이 추가되면 여기에 표시돼요.</span>
           </div>`
        : `${d.sections.length
              ? d.sections.map((s) => sec(esc(s.name), s.html, '', 'desc-sec')).join('')
              : sec('설명', '<div class="empty-box">작성된 설명이 없어요</div>')}
           ${sec('댓글', comments || '<div class="empty-box">아직 댓글이 없어요</div>', `<span class="n">${d.comments.length}개</span>`, comments ? 'flush cm-sec' : 'cm-sec')}`}
    </body></html>`);
}

$('dBodyState').addEventListener('click', (e) => {
  if (e.target.closest('[data-act="retryDetail"]') && openKey) loadDetailBody(openKey, true);
});

// 리스트/보드에서 이슈에 마우스를 잠깐 올리면 상세를 미리 불러옴
let prefetchTimer;
$('content').addEventListener('mouseover', (e) => {
  const key = e.target.closest('[data-key]')?.dataset.key;
  clearTimeout(prefetchTimer);
  if (key) prefetchTimer = setTimeout(() => fetchDetail(key).catch(() => {}), 150);
});

// ---------- 상태 변경 ----------
let openKey = null;

async function toggleStatusMenu() {
  const menu = $('dMenu');
  if (!menu.classList.contains('hidden')) { menu.classList.add('hidden'); return; }
  menu.classList.remove('hidden');
  menu.innerHTML = '<div class="menu-msg">불러오는 중…</div>';
  const key = openKey;
  try {
    const list = await api(`/api/issues/${encodeURIComponent(key)}/transitions`);
    if (key !== openKey) return;
    const current = state.issues.find((i) => i.key === key)?.status;
    const items = list.filter((t) => t.to !== current);
    menu.innerHTML = items.length
      ? items.map((t) => `
          <button class="menu-item" data-tid="${esc(t.id)}">
            <span class="status ${esc(t.toCategory)}">${esc(t.to)}</span>
            ${t.name !== t.to ? `<span class="menu-sub">${esc(t.name)}</span>` : ''}
          </button>`).join('')
      : '<div class="menu-msg">바꿀 수 있는 상태가 없어요</div>';
  } catch (e) {
    menu.innerHTML = `<div class="menu-msg error">${esc(e.message)}</div>`;
  }
}

async function applyTransition(tid) {
  const key = openKey;
  const btn = $('dStatusBtn');
  $('dMenu').classList.add('hidden');
  btn.disabled = true;
  btn.classList.add('busy');
  try {
    const r = await api(`/api/issues/${encodeURIComponent(key)}/transitions`, { id: tid });
    const issue = state.issues.find((i) => i.key === key);
    if (issue) Object.assign(issue, { status: r.status, statusCategory: r.statusCategory, updated: r.updated });
    fillFilters();
    render();
    loadSummary();
    if (key === openKey) {
      btn.innerHTML = `${statusEl(r)}<span class="caret">▾</span>`;
      toast(`${key} → ${r.status}`);
    }
  } catch (e) {
    const msg = /\b400\b/.test(e.message)
      ? '필수 입력 항목이 있는 전환이라 여기서 바꿀 수 없어요. Jira에서 직접 변경해 주세요.'
      : e.message;
    toast(`상태 변경 실패: ${msg}`, true);
  } finally {
    btn.disabled = false;
    btn.classList.remove('busy');
  }
}

let toastTimer;
function toast(text, isError = false) {
  const t = $('toast');
  t.textContent = text;
  t.className = 'toast' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), isError ? 5000 : 2500);
}

$('dMeta').addEventListener('click', (e) => {
  if (e.target.closest('#dStatusBtn')) return toggleStatusMenu();
  const item = e.target.closest('.menu-item');
  if (item) applyTransition(item.dataset.tid);
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('.picker')) $('dMenu')?.classList.add('hidden');
});

// ---------- 이벤트 ----------
function setView(v) {
  state.view = v;
  localStorage.setItem('view', v);
  document.querySelectorAll('.seg [data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
  if (state.issues.length) render();
}

$('scope').addEventListener('change', () => {
  const custom = $('scope').value === 'custom';
  $('jqlWrap').classList.toggle('hidden', !custom);
  if (custom) { $('jql').value ||= SCOPES.open; $('jql').focus(); } else load();
});
$('jql').addEventListener('keydown', (e) => { if (e.key === 'Enter') load(); });
['search', 'fProject', 'fStatus', 'fPriority', 'sort'].forEach((id) =>
  $(id).addEventListener(id === 'search' ? 'input' : 'change', render));
$('refresh').addEventListener('click', () => { load(); loadSummary(true); });
document.addEventListener('visibilitychange', autoRefresh);
window.addEventListener('focus', autoRefresh);
document.querySelectorAll('.seg [data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
$('stats').addEventListener('click', (e) => {
  if (e.target.closest('[data-act="readAll"]')) return markAllSeen(scopedIssues());
  const tab = e.target.closest('.tab');
  if (!tab) return;
  state.quick = tab.dataset.quick;
  news.hold = new Set(state.quick === 'news' ? scopedIssues().filter(hasNews).map((i) => i.key) : []);
  render();
});
$('content').addEventListener('click', (e) => {
  if (e.target.closest('[data-act="resetFilters"]')) return resetFilters();
  if (e.target.closest('[data-act="showAllProjects"]')) return window.setShowAllProjects(true);
  const el = e.target.closest('[data-key]');
  if (el) openDetail(el.dataset.key);
});
$('dClose').addEventListener('click', closeDetail);
$('dBack').addEventListener('click', backDetail);

// 상세 창 전체 화면 (설정 기억)
function setFull(on) {
  $('drawer').classList.toggle('full', on);
  $('dFull').textContent = on ? '⤡' : '⤢';
  $('dFull').title = on ? '기본 크기로' : '전체 화면';
  localStorage.setItem('drawerFull', on ? '1' : '');
}
setFull(localStorage.getItem('drawerFull') === '1');
$('dFull').addEventListener('click', () => setFull(!$('drawer').classList.contains('full')));
$('backdrop').addEventListener('click', closeDetail);
document.addEventListener('keydown', (e) => {
  if (!$('lightbox').classList.contains('hidden')) {
    if (e.key === 'Escape') closeLightbox();
    if (e.key === 'ArrowLeft') moveLightbox(-1);
    if (e.key === 'ArrowRight') moveLightbox(1);
    return;
  }
  if (e.key === 'Escape') closeDetail();
});

// ---------- 이미지 뷰어 ----------
const lb = { items: [], index: 0 };

function openLightbox(items, index) {
  lb.items = items;
  lb.index = Math.max(0, index);
  $('lightbox').classList.remove('hidden');
  showLightbox();
}
function closeLightbox() {
  $('lightbox').classList.add('hidden');
  $('lbImg').removeAttribute('src');
}
function moveLightbox(step) {
  if (lb.items.length < 2) return;
  lb.index = (lb.index + step + lb.items.length) % lb.items.length;
  showLightbox();
}
function showLightbox() {
  const it = lb.items[lb.index];
  $('lightbox').classList.remove('zoomed');
  $('lbImg').src = it.src;
  $('lbName').textContent = it.name || '';
  $('lbCount').textContent = lb.items.length > 1 ? `${lb.index + 1} / ${lb.items.length}` : '';
  $('lbOpen').href = it.src;
  $('lbPrev').classList.toggle('hidden', lb.items.length < 2);
  $('lbNext').classList.toggle('hidden', lb.items.length < 2);
}

$('lightbox').addEventListener('click', (e) => {
  if (e.target.closest('#lbClose') || e.target === $('lightbox') || e.target === $('lbStage')) return closeLightbox();
  if (e.target.closest('#lbPrev')) return moveLightbox(-1);
  if (e.target.closest('#lbNext')) return moveLightbox(1);
  if (e.target === $('lbImg')) $('lightbox').classList.toggle('zoomed'); // 화면 맞춤 ↔ 원본 크기
});

// ---------- 시작 ----------
(async () => {
  setView(state.view);
  try {
    const me = await api('/api/me');
    state.baseUrl = me.baseUrl;
    $('me').innerHTML = `<span>${esc(me.displayName)}</span>${me.avatarUrl ? `<img src="${esc(me.avatarUrl)}" alt="" />` : ''}`;
  } catch (e) {
    const hint = /\b(401|403)\b/.test(e.message)
      ? '.env 의 JIRA_EMAIL / JIRA_API_TOKEN 값을 확인해 주세요.'
      : /연결하지 못했어요|Failed to fetch/.test(e.message)
        ? '네트워크나 VPN 상태를 확인하고, 대시보드 서버가 켜져 있는지 확인한 뒤 새로고침해 주세요.'
        : '.env 의 JIRA_BASE_URL / JIRA_EMAIL / JIRA_API_TOKEN 값을 확인해 주세요.';
    $('content').innerHTML = `<p class="msg error">Jira 연결 실패: ${esc(e.message)}\n\n${hint}</p>`;
    return;
  }
  load();
})();
