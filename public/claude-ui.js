// 상세 패널의 "Claude 작업" 영역
// app.js 의 $, esc, api, state, toast, statusEl, render, fillFilters, openKey 를 사용

const cl = {
  key: null,
  run: null,        // 현재 보여주는 작업
  es: null,         // EventSource
  mode: 'idle',     // idle | form | run
  workspaces: [],
  currentWs: localStorage.getItem('currentWs') || '', // 메인 화면에서 고른 작업 폴더
};

const RUN_LABEL = { running: '진행 중', done: '완료', failed: '실패', canceled: '중지됨', interrupted: '중단됨' };

window.onDetailOpen = async (key) => {
  closeStream();
  cl.key = key;
  cl.run = null;
  cl.mode = 'idle';
  renderClaude();
  try {
    const runs = await api('/api/runs?key=' + encodeURIComponent(key));
    if (cl.key !== key) return;
    if (runs[0]) showRun(runs[0].id);
  } catch { /* 이력이 없어도 무시 */ }
};
window.onDetailClose = () => { closeStream(); cl.key = null; };

function closeStream() { cl.es?.close(); cl.es = null; }

async function loadWorkspaces() {
  cl.workspaces = await api('/api/workspaces');
  if (!cl.workspaces.some((w) => w.id === cl.currentWs)) setCurrentWs(cl.workspaces[0]?.id || '');
  renderWsPicker();
  refreshIssues();
}

const currentWs = () => cl.workspaces.find((w) => w.id === cl.currentWs);

function setCurrentWs(id) {
  cl.currentWs = id;
  localStorage.setItem('currentWs', id);
  renderWsPicker();
  refreshIssues();
  if (cl.mode === 'form') renderClaude();
}

// ---------- 작업 폴더 ↔ Jira 프로젝트 연결 ----------
let showAllProjects = localStorage.getItem('showAllProjects') === '1';

// 이슈 목록을 좁힐 프로젝트 키 목록. 좁히지 않을 때는 null
window.scopeProjects = () => {
  const projects = currentWs()?.projects;
  return !showAllProjects && projects?.length ? projects : null;
};
window.setShowAllProjects = (on) => {
  showAllProjects = on;
  localStorage.setItem('showAllProjects', on ? '1' : '');
  renderWsPicker();
  refreshIssues();
};
function refreshIssues() {
  renderSummary();
  if (!state.issues.length) return;
  fillFilters();
  render();
}

// 이슈와 작업 폴더가 맞지 않으면 안내 문구 (서버의 mismatch 와 같은 규칙)
function wsMismatch(key, ws) {
  const project = key.split('-')[0].toUpperCase();
  if (!ws || ws.projects.includes(project)) return '';
  if (ws.projects.length) return `${project} 프로젝트는 ${ws.name} 폴더에 연결되어 있지 않아요.`;
  const other = cl.workspaces.find((w) => w.projects.includes(project));
  return other ? `${project} 프로젝트는 ${other.name} 폴더에 연결되어 있어요.` : '';
}

// 고를 수 있는 프로젝트: 내 이슈(완료 포함)가 있는 프로젝트 + 이미 연결된 프로젝트. 연결된 것이 위
let myProjects = null; // [{ key, name, total, open }], 메뉴를 처음 열 때 불러옴
function projectChoices(ws) {
  const map = new Map((myProjects || []).map((p) => [p.key, { ...p }]));
  for (const i of state.issues) if (!map.has(i.project)) map.set(i.project, { key: i.project, name: i.projectName });
  for (const k of ws.projects) if (!map.has(k)) map.set(k, { key: k, name: '' });
  return [...map.values()].map((p) => ({ ...p, linked: ws.projects.includes(p.key) }))
    .sort((a, b) => b.linked - a.linked || (b.open || 0) - (a.open || 0) || (b.total || 0) - (a.total || 0) || a.key.localeCompare(b.key));
}

function renderProjectList() {
  const cur = currentWs();
  const box = $('wsProjects');
  if (!cur || !box) return;
  const all = projectChoices(cur);
  $('wsProjSearch')?.classList.toggle('hidden', all.length <= 10);
  const q = ($('wsProjSearch')?.value || '').trim().toLowerCase();
  const items = all.filter((p) => !q || p.key.toLowerCase().includes(q) || (p.name || '').toLowerCase().includes(q));
  box.innerHTML = items.map((p) => `
    <label class="ws-proj"><input type="checkbox" data-proj="${esc(p.key)}" ${p.linked ? 'checked' : ''} />
      <span>${esc(p.key)}</span> <span class="menu-sub">${esc(p.name)}</span>
      ${p.total ? `<span class="ws-proj-n" title="미완료 / 전체 내 이슈">${p.open} / ${p.total}</span>` : ''}</label>`).join('')
    || `<div class="menu-msg">${q ? '검색 결과가 없어요' : '내 이슈가 있는 프로젝트가 없어요'}</div>`;
  if (myProjects === null) box.insertAdjacentHTML('beforeend', '<div class="menu-msg">완료된 이슈의 프로젝트도 불러오는 중…</div>');
}

let projectsLoading = false;
async function loadMyProjects() {
  if (myProjects || projectsLoading) return;
  projectsLoading = true;
  try {
    myProjects = await api('/api/projects');
  } catch (e) {
    toast(`프로젝트 목록을 불러오지 못했어요: ${e.message}`, true);
  } finally {
    projectsLoading = false;
  }
  renderProjectList();
}

async function toggleProject(ws, project, on) {
  const before = ws.projects;
  ws.projects = on ? [...before, project] : before.filter((p) => p !== project);
  const redraw = () => {
    const q = $('wsProjSearch')?.value || ''; // 검색어 유지
    renderWsPicker();
    if ($('wsProjSearch')) $('wsProjSearch').value = q;
    openWsMenu();
    refreshIssues();
    if (cl.mode === 'form') renderClaude();
  };
  redraw();
  try {
    await api(`/api/workspaces/${encodeURIComponent(ws.id)}/projects`, { projects: ws.projects });
  } catch (err) {
    ws.projects = before;
    redraw();
    throw err;
  }
}

function openWsMenu() {
  renderProjectList(); // 이슈 목록이 나중에 불러와지므로 열 때마다 다시 채움
  loadMyProjects();
  $('wsMenu').classList.remove('hidden');
}

const shortPath = (p) => p.replace(/^\/Users\/[^/]+/, '~');

// ---------- 메인 화면: 작업 폴더 선택 ----------
function renderWsPicker() {
  const cur = currentWs();
  $('wsPicker').innerHTML = `
    <button class="ws-btn" id="wsBtn" title="${cur ? esc(cur.path) : 'Claude 작업 폴더 선택'}">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
      <span class="ws-label">${cur ? esc(cur.name) : '작업 폴더 선택'}</span><span class="caret">▾</span>
    </button>
    <div class="menu ws-menu hidden" id="wsMenu">
      ${cl.workspaces.map((w) => `
        <button class="menu-item ws-item ${w.id === cl.currentWs ? 'on' : ''}" data-ws="${esc(w.id)}">
          <span class="ws-name">${w.id === cl.currentWs ? '✓ ' : ''}${esc(w.name)}</span>
          <span class="menu-sub">${esc(shortPath(w.path))}</span>
        </button>`).join('') || '<div class="menu-msg">등록된 작업 폴더가 없어요</div>'}
      <div class="menu-sep"></div>
      ${cur ? `<div class="ws-proj-title">"${esc(cur.name)}"에 연결할 Jira 프로젝트 <span class="hint">· 내 이슈가 있는 곳</span></div>
      <input id="wsProjSearch" class="ws-proj-search hidden" type="search" placeholder="프로젝트 검색" />
      <div id="wsProjects" class="ws-projects"></div>
      <div class="menu-sep"></div>` : ''}
      <button class="menu-item" data-wsact="pick">+ Finder에서 폴더 추가</button>
      ${cur ? `<button class="menu-item danger" data-wsact="remove">"${esc(cur.name)}" 목록에서 빼기</button>` : ''}
    </div>
    ${!cur ? '' : cur.projects.length
      ? `<div class="seg ws-scope">
          <button data-wsact="scopeLinked" class="${showAllProjects ? '' : 'active'}" title="${esc(cur.projects.join(', '))}">폴더 이슈만</button>
          <button data-wsact="scopeAll" class="${showAllProjects ? 'active' : ''}">전체 보기</button>
        </div>`
      : '<button class="btn ghost" data-wsact="link">Jira 프로젝트 연결</button>'}`;
}

$('wsPicker').addEventListener('click', async (e) => {
  if (e.target.closest('#wsBtn')) {
    return $('wsMenu').classList.contains('hidden') ? openWsMenu() : $('wsMenu').classList.add('hidden');
  }
  const item = e.target.closest('[data-ws]');
  if (item) { setCurrentWs(item.dataset.ws); toast(`작업 폴더: ${currentWs()?.name}`); return; }
  const act = e.target.closest('[data-wsact]')?.dataset.wsact;
  try {
    if (act === 'link') openWsMenu();
    if (act === 'scopeLinked') window.setShowAllProjects(false);
    if (act === 'scopeAll') window.setShowAllProjects(true);
    if (act === 'pick') await pickWorkspace();
    if (act === 'remove') {
      const cur = currentWs();
      if (!cur || !confirm(`목록에서 "${cur.name}" 폴더를 뺄까요? (실제 폴더는 지워지지 않아요)`)) return;
      await fetch('/api/workspaces/' + encodeURIComponent(cur.id), { method: 'DELETE' });
      cl.currentWs = '';
      await loadWorkspaces();
    }
  } catch (err) { toast(err.message, true); }
});
$('wsPicker').addEventListener('input', (e) => { if (e.target.id === 'wsProjSearch') renderProjectList(); });
$('wsPicker').addEventListener('change', async (e) => {
  const project = e.target.dataset.proj;
  if (!project) return;
  try { await toggleProject(currentWs(), project, e.target.checked); } catch (err) { toast(err.message, true); }
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('#wsPicker')) $('wsMenu')?.classList.add('hidden');
});

async function pickWorkspace() {
  $('wsMenu')?.classList.add('hidden');
  toast('Finder 창에서 프로젝트 폴더를 선택하세요');
  const ws = await api('/api/workspaces/pick', {});
  if (ws.canceled) return;
  await loadWorkspaces();
  setCurrentWs(ws.id);
  toast(`작업 폴더: ${ws.name}`);
}

loadWorkspaces().catch(() => renderWsPicker());

// ---------- 렌더 ----------
function renderClaude() {
  const box = $('dClaude');
  if (cl.mode === 'form') return renderForm(box);
  if (cl.mode === 'run' && cl.run) return renderRun(box);
  box.innerHTML = `
    <div class="cl-head">
      <span class="cl-title">Claude 작업</span>
      <button class="btn small primary" data-act="new">Claude로 작업 시작</button>
    </div>`;
}

// 기준 브랜치 정보 (폴더 + 이슈별로 한 번 불러옴)
const branchCache = new Map();
async function loadBranches(ws, key) {
  const id = `${ws.id}|${key}`;
  if (branchCache.has(id)) return;
  branchCache.set(id, null);
  try {
    branchCache.set(id, await api(`/api/workspaces/${encodeURIComponent(ws.id)}/branches?key=${encodeURIComponent(key)}`));
  } catch (e) {
    branchCache.set(id, { error: e.message });
  }
  if (cl.mode === 'form' && cl.key === key && currentWs()?.id === ws.id) renderClaude();
}

function branchField(ws, key) {
  const info = branchCache.get(`${ws.id}|${key}`);
  if (!info) { loadBranches(ws, key); return '<p class="cl-note">브랜치 확인 중…</p>'; }
  if (info.error) return `<p class="cl-warn">브랜치 목록을 불러오지 못했어요: ${esc(info.error)}</p>`;
  if (info.existing) {
    return `<p class="cl-note">브랜치 <code>feature/${esc(key)}</code>가 이미 있어서 그 브랜치에서 이어서 작업해요.</p>`;
  }
  const prev = $('clBase')?.value; // 다시 그려도 고른 값 유지
  const pick = prev || info.suggested;
  const opt = (b) => `<option ${b === pick ? 'selected' : ''}>${esc(b)}</option>`;
  return `
    <label class="cl-field"><span>기준 브랜치 <span class="hint">· 여기서 <code>feature/${esc(key)}</code>를 새로 만들어요. 폴더별로 기억해요</span></span>
      <select id="clBase">
        <optgroup label="로컬 브랜치">${info.local.map(opt).join('')}</optgroup>
        ${info.remote.length ? `<optgroup label="원격 브랜치">${info.remote.map(opt).join('')}</optgroup>` : ''}
      </select>
    </label>
    ${info.saved ? '' : '<p class="cl-note">이 폴더는 아직 기준 브랜치가 정해지지 않아서 원격 기본 브랜치를 골라 뒀어요. 맞는지 확인해 주세요.</p>'}
    <p class="cl-note">지금 폴더는 <code>${esc(info.current)}</code> 브랜치에 있어요. 어느 브랜치에 있든 기준 브랜치에서 새로 만들어요.</p>`;
}

function renderForm(box) {
  const cur = currentWs();
  const wrong = wsMismatch(cl.key, cur);
  const typed = $('clInstr')?.value || ''; // 폴더를 바꿔 다시 그려도 입력한 내용 유지
  const info = cur && branchCache.get(`${cur.id}|${cl.key}`);
  const ready = cur && info && !info.error;
  box.innerHTML = `
    <div class="cl-head">
      <span class="cl-title">Claude 작업 시작</span>
      <button class="btn small ghost" data-act="cancelForm">취소</button>
    </div>
    ${cur
      ? `<div class="cl-ws">작업 폴더 <b>${esc(cur.name)}</b> <span class="menu-sub">${esc(shortPath(cur.path))}</span>
           <span class="hint">· 메인 화면 위쪽에서 변경</span></div>`
      : `<div class="cl-ws warn">작업 폴더가 정해지지 않았어요.
           <button class="btn small" data-act="pickWs">Finder에서 선택</button></div>`}
    ${wrong ? `<p class="cl-warn">⚠️ ${esc(wrong)} 다른 저장소의 코드를 수정하게 될 수 있으니 작업 폴더를 확인해 주세요.</p>` : ''}
    ${cur ? branchField(cur, cl.key) : ''}
    <label class="cl-field"><span>추가 지시 <span class="hint">(선택)</span></span>
      <textarea id="clInstr" rows="3" placeholder="예: UI는 건드리지 말고 API 응답 처리만 고쳐줘">${esc(typed)}</textarea>
    </label>
    <p class="cl-note">브랜치 <code>feature/${esc(cl.key)}</code>에서 작업하고 로컬에 커밋까지만 해요. push는 하지 않아요.</p>
    <div class="cl-actions"><button class="btn small primary" data-act="start" ${ready ? '' : 'disabled'}>시작</button></div>`;
}

function renderRun(box) {
  const r = cl.run;
  const running = r.status === 'running';
  const head = `
    <div class="cl-head">
      <span class="cl-title">Claude 작업 <span class="run-badge ${r.status}">${RUN_LABEL[r.status] || r.status}</span></span>
      ${running
        ? '<button class="btn small" data-act="cancelRun">중지</button>'
        : '<button class="btn small ghost" data-act="new">새 작업</button>'}
    </div>
    <div class="cl-sub">${esc(r.workspaceName)} · <code>${esc(r.branch)}</code>${r.costUsd ? ` · $${r.costUsd.toFixed(2)}` : ''}</div>`;

  const log = `<div class="cl-log" id="clLog">${(r.log || []).map(logLine).join('')}</div>`;

  if (running) { box.innerHTML = head + log; scrollLog(); return; }

  const commits = r.commits?.length
    ? `<ul class="cl-commits">${r.commits.map((c) => `<li><code>${esc(c.sha)}</code> ${esc(c.subject)}</li>`).join('')}</ul>`
    : r.status === 'done' && !r.uncommitted
      ? '<p class="cl-note">코드를 바꾸지 않고 끝났어요. 이유는 위 Claude 답변을 확인해 주세요.</p>'
      : '<p class="cl-warn">커밋이 만들어지지 않았어요.</p>';
  const uncommitted = r.uncommitted
    ? `<p class="cl-warn">커밋되지 않은 변경이 남아 있어요:</p><pre class="cl-pre">${esc(r.uncommitted)}</pre>` : '';
  const applied = r.applied
    ? `<p class="cl-ok">✓ Jira 반영 완료 → ${esc(r.applied.status)}</p>`
    : `<div class="cl-apply">
         <select id="clTransition"><option value="">불러오는 중…</option></select>
         <button class="btn small primary" data-act="apply" disabled>Jira 반영</button>
       </div>`;

  const followUp = r.sessionId
    ? `<div class="cl-follow">
         <textarea id="clFollow" rows="2" placeholder="이어서 요청하기 (예: 테스트 코드도 추가해줘)  ⌘+Enter로 보내기"></textarea>
         <button class="btn small primary" data-act="continue">보내기</button>
       </div>`
    : '';

  box.innerHTML = head + `
    <div class="cl-chat">${conversation(r)}</div>
    ${followUp}
    <h4 class="cl-h">커밋</h4>${commits}${uncommitted}
    ${r.diffStat ? '<details id="clDiff"><summary>코드 변경 내용 보기</summary><div class="df-body"></div></details>' : ''}
    <details><summary>진행 로그</summary>${log}</details>
    <h4 class="cl-h">결과를 확인했으면 Jira 상태 변경</h4>${applied}`;

  if (!r.applied) loadTransitionOptions();
}

// ---------- 코드 변경 내용 ----------
const DIFF_LABEL = { added: '추가', deleted: '삭제', renamed: '이름 변경', modified: '수정' };
const DIFF_AUTO_OPEN = 300; // 이보다 긴 파일은 접어 둠

async function loadDiff(details) {
  const body = details.querySelector('.df-body');
  if (details.dataset.state) return; // 이미 불러왔거나 불러오는 중
  details.dataset.state = 'loading';
  body.innerHTML = '<p class="cl-note">불러오는 중…</p>';
  try {
    const { files } = await api(`/api/runs/${encodeURIComponent(cl.run.id)}/diff`);
    body.innerHTML = renderDiff(files);
  } catch (e) {
    delete details.dataset.state; // 접었다 펴면 다시 시도
    body.innerHTML = `<p class="cl-warn">${esc(e.message)}</p>`;
  }
}

function renderDiff(files) {
  if (!files.length) return '<p class="cl-note">변경된 코드가 없어요.</p>';
  const sum = (k) => files.reduce((a, f) => a + f[k], 0);
  return `<p class="cl-note">파일 ${files.length}개 · <span class="df-plus">+${sum('added')}</span> <span class="df-minus">−${sum('deleted')}</span></p>`
    + files.map(diffFile).join('');
}

function diffFile(f) {
  const rows = f.lines.map((l) => `<tr class="df-${l.t}"><td class="df-no">${l.o ?? ''}</td><td class="df-no">${l.n ?? ''}</td><td class="df-code">${esc(l.s)}</td></tr>`).join('');
  const empty = f.binary ? '이미지 같은 바이너리 파일이라 내용을 표시하지 않아요.' : '내용 변경은 없어요.';
  return `
    <details class="df-file" ${f.lines.length <= DIFF_AUTO_OPEN ? 'open' : ''}>
      <summary><span class="df-path">${f.oldPath ? `${esc(f.oldPath)} → ` : ''}${esc(f.path)}</span>
        <span class="df-tag">${DIFF_LABEL[f.status]}</span>
        <span class="df-plus">+${f.added}</span> <span class="df-minus">−${f.deleted}</span></summary>
      ${rows ? `<div class="df-scroll"><table class="df-table"><tbody>${rows}</tbody></table></div>` : f.truncated ? '' : `<p class="cl-note">${empty}</p>`}
      ${f.truncated ? '<p class="cl-warn">변경이 많아서 일부만 표시했어요. 전체는 에디터에서 확인해 주세요.</p>' : ''}
    </details>`;
}

// toggle 이벤트는 버블링되지 않아서 캡처 단계에서 받음
$('dClaude').addEventListener('toggle', (e) => {
  if (e.target.id === 'clDiff' && e.target.open) loadDiff(e.target);
}, true);

// 로그에서 대화만 추림: 내 요청 + 각 요청에 대한 Claude의 마지막 응답
// Claude 답변의 마크다운을 간단히 서식 적용 (모든 내용은 먼저 이스케이프하므로 HTML은 그대로 글자로 보임)
function mdInline(s) {
  return s.split(/(`[^`\n]+`)/).map((part, i) => (i % 2
    ? `<code>${esc(part.slice(1, -1))}</code>`
    : esc(part).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>'))).join('');
}
function md(src) {
  const out = [];
  let para = [], list = null, code = null;
  const flushPara = () => { if (para.length) out.push(`<p>${para.map(mdInline).join('<br>')}</p>`); para = []; };
  const flushList = () => { if (list) out.push(`<${list.tag}>${list.items.map((x) => `<li${x.sub ? ' class="sub"' : ''}>${mdInline(x.text)}</li>`).join('')}</${list.tag}>`); list = null; };
  for (const line of String(src || '').split('\n')) {
    if (code) {
      if (/^\s*```/.test(line)) { out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`); code = null; } else code.push(line);
      continue;
    }
    if (/^\s*```/.test(line)) { flushPara(); flushList(); code = []; continue; }
    const h = line.match(/^#{1,6}\s+(.*)$/);
    const li = line.match(/^(\s*)([-*]|\d+\.)\s+(.*)$/);
    if (h) { flushPara(); flushList(); out.push(`<h5>${mdInline(h[1])}</h5>`); }
    else if (li) {
      flushPara();
      const tag = /\d/.test(li[2]) ? 'ol' : 'ul';
      const sub = li[1].length >= 2;
      if (!list || (list.tag !== tag && !sub)) { flushList(); list = { tag, items: [] }; }
      list.items.push({ text: li[3], sub });
    } else if (!line.trim()) { flushPara(); flushList(); }
    else if (list && /^\s{2,}/.test(line)) list.items[list.items.length - 1].text += ' ' + line.trim();
    else { flushList(); para.push(line); }
  }
  if (code) out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
  flushPara(); flushList();
  return out.join('');
}

function conversation(r) {
  const log = r.log || [];
  if (!log.some((e) => e.type === 'user')) {
    return r.resultText ? `<div class="msg-claude md">${md(r.resultText)}</div>` : '';
  }
  const out = [];
  let lastText = null;
  const flush = () => { if (lastText) out.push(`<div class="msg-claude md">${md(lastText)}</div>`); lastText = null; };
  for (const e of log) {
    if (e.type === 'user') { flush(); out.push(`<div class="msg-user">${esc(e.text)}</div>`); }
    if (e.type === 'text') lastText = e.text;
  }
  // 마지막 요청에 대한 답이 중간 메시지 없이 결과 요약에만 있으면 그걸 보여줌
  if (!lastText && r.status !== 'running' && out.length && out[out.length - 1].startsWith('<div class="msg-user"')) lastText = r.resultText;
  flush();
  return out.join('');
}

function logLine(e) {
  return `<div class="ll ${esc(e.type)}">${esc(e.text)}</div>`;
}
function scrollLog() {
  const el = $('clLog');
  if (el) el.scrollTop = el.scrollHeight;
}

async function loadTransitionOptions() {
  const key = cl.key;
  const sel = $('clTransition');
  try {
    const list = await api(`/api/issues/${encodeURIComponent(key)}/transitions`);
    if (cl.key !== key || !$('clTransition')) return;
    const current = state.issues.find((i) => i.key === key)?.status;
    const items = list.filter((t) => t.to !== current);
    sel.innerHTML = items.length
      ? '<option value="">바꿀 상태 선택</option>' + items.map((t) =>
          `<option value="${esc(t.id)}">${esc(t.to)}${t.name !== t.to ? ` (${esc(t.name)})` : ''}</option>`).join('')
      : '<option value="">바꿀 수 있는 상태가 없어요</option>';
  } catch (e) {
    sel.innerHTML = `<option value="">상태 목록 실패: ${esc(e.message)}</option>`;
  }
}

// ---------- 작업 보기 / 스트림 ----------
function showRun(id) {
  closeStream();
  cl.mode = 'run';
  const key = cl.key;
  const es = new EventSource(`/api/runs/${encodeURIComponent(id)}/events`);
  cl.es = es;
  es.addEventListener('snapshot', (ev) => {
    if (cl.key !== key) return;
    cl.run = JSON.parse(ev.data);
    renderClaude();
    if (cl.run.status !== 'running') closeStream();
  });
  es.addEventListener('log', (ev) => {
    if (cl.key !== key || !cl.run) return;
    const entry = JSON.parse(ev.data);
    cl.run.log.push(entry);
    $('clLog')?.insertAdjacentHTML('beforeend', logLine(entry));
    scrollLog();
  });
  es.addEventListener('done', (ev) => {
    if (cl.key !== key) return;
    cl.run = { ...JSON.parse(ev.data), log: cl.run?.log || [] };
    closeStream();
    renderClaude();
    toast(`${cl.run.key} Claude 작업 ${RUN_LABEL[cl.run.status]}`, cl.run.status !== 'done');
  });
  es.onerror = () => { if (cl.run?.status !== 'running') closeStream(); };
}

// ---------- 동작 ----------
$('dClaude').addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  try {
    if (act === 'new') {
      branchCache.clear();
      closeStream();
      await loadWorkspaces();
      cl.mode = 'form';
      renderClaude();
    }
    if (act === 'cancelForm') {
      cl.mode = cl.run ? 'run' : 'idle';
      if (cl.run) return showRun(cl.run.id);
      renderClaude();
    }
    if (act === 'pickWs') await pickWorkspace();
    if (act === 'start') {
      const workspaceId = cl.currentWs;
      if (!workspaceId) return toast('메인 화면 위쪽에서 작업 폴더를 먼저 골라 주세요', true);
      const wrong = wsMismatch(cl.key, currentWs());
      if (wrong && !confirm(`${wrong}\n\n그래도 ${currentWs().name} 폴더에서 ${cl.key} 작업을 시작할까요?`)) return;
      // 작업이 끝났을 때 다른 탭에 있어도 알 수 있게 (처음 한 번만 브라우저가 물어봄)
      if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
      e.target.disabled = true;
      const baseBranch = $('clBase')?.value;
      const run = await api('/api/runs', { key: cl.key, workspaceId, instruction: $('clInstr').value, allowMismatch: !!wrong, baseBranch });
      for (const k of branchCache.keys()) if (k.startsWith(`${workspaceId}|`)) branchCache.delete(k); // 브랜치/기억값이 바뀜
      showRun(run.id);
      window.kickRuns();
    }
    if (act === 'continue') {
      const message = $('clFollow').value.trim();
      if (!message) return;
      e.target.disabled = true;
      await api(`/api/runs/${encodeURIComponent(cl.run.id)}/continue`, { message });
      showRun(cl.run.id);
      window.kickRuns();
    }
    if (act === 'cancelRun') {
      if (!confirm('Claude 작업을 중지할까요? 이미 바뀐 파일은 그대로 남아요.')) return;
      await api(`/api/runs/${encodeURIComponent(cl.run.id)}/cancel`, {});
    }
    if (act === 'apply') {
      const transitionId = $('clTransition').value;
      if (!transitionId) return;
      e.target.disabled = true;
      const r = await api(`/api/runs/${encodeURIComponent(cl.run.id)}/apply`, { transitionId });
      cl.run = { ...r.run, log: cl.run.log };
      const issue = state.issues.find((i) => i.key === r.key);
      if (issue) Object.assign(issue, { status: r.status, statusCategory: r.statusCategory, updated: r.updated });
      fillFilters();
      render();
      loadSummary();
      const btn = $('dStatusBtn');
      if (btn) btn.innerHTML = `${statusEl(r)}<span class="caret">▾</span>`;
      renderClaude();
      toast(`${r.key} → ${r.status}`);
    }
  } catch (err) {
    toast(err.message, true);
    const btn = e.target.closest('button');
    if (btn) btn.disabled = false;
  }
});

$('dClaude').addEventListener('keydown', (e) => {
  if (e.target.id === 'clFollow' && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    $('dClaude').querySelector('[data-act="continue"]')?.click();
  }
});

$('dClaude').addEventListener('change', (e) => {
  if (e.target.id === 'clTransition') {
    const btn = $('dClaude').querySelector('[data-act="apply"]');
    if (btn) btn.disabled = !e.target.value;
  }
});

// ---------- 진행 중 작업 목록 + 완료 알림 ----------
// 상세 창을 열어 두지 않아도 작업이 끝나면 알려줌. 진행 중일 때는 자주, 아니면 가끔 확인
const runWatch = { known: null, runs: [], timer: null, baseTitle: document.title };

async function pollRuns() {
  clearTimeout(runWatch.timer);
  try {
    const runs = await api('/api/runs');
    const prev = runWatch.known;
    runWatch.known = new Map(runs.map((r) => [r.id, r.status]));
    runWatch.runs = runs;
    if (prev) for (const r of runs) if (prev.get(r.id) === 'running' && r.status !== 'running') notifyRunDone(r);
    renderRunsPicker();
  } catch { /* 서버가 잠깐 꺼져 있어도 다음에 다시 확인 */ }
  const running = runWatch.runs.some((r) => r.status === 'running');
  runWatch.timer = setTimeout(pollRuns, running ? 4000 : 30000);
}
window.kickRuns = () => setTimeout(pollRuns, 500);

function notifyRunDone(r) {
  const label = RUN_LABEL[r.status] || r.status;
  // 그 이슈를 보고 있으면 상세 창에서 이미 알려줌
  if (openKey !== r.key) toast(`${r.key} Claude 작업 ${label}`, r.status !== 'done');
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    const n = new Notification(`${r.key} Claude 작업 ${label}`, { body: r.summary || '', tag: r.id });
    n.onclick = () => { window.focus(); openDetail(r.key); n.close(); };
  }
}

function renderRunsPicker() {
  const box = $('runsPicker');
  const runs = runWatch.runs;
  const running = runs.filter((r) => r.status === 'running');
  document.title = running.length ? `(작업 중 ${running.length}) ${runWatch.baseTitle}` : runWatch.baseTitle;
  if (!runs.length) { box.innerHTML = ''; return; }
  const open = !$('runsMenu')?.classList.contains('hidden') && !!$('runsMenu');
  const recent = [...running, ...runs.filter((r) => r.status !== 'running')].slice(0, 15);
  box.innerHTML = `
    <button class="btn ghost runs-btn ${running.length ? 'busy' : ''}" id="runsBtn" title="Claude 작업 목록">
      ${running.length ? `<span class="spin"></span>작업 중 ${running.length}` : 'Claude 작업'}
    </button>
    <div class="menu runs-menu ${open ? '' : 'hidden'}" id="runsMenu">
      ${recent.map((r) => `
        <button class="menu-item run-item" data-runkey="${esc(r.key)}">
          <span class="run-line"><span class="run-badge ${esc(r.status)}">${RUN_LABEL[r.status] || esc(r.status)}</span>
            <b>${esc(r.key)}</b><span class="run-sum">${esc(r.summary || '')}</span></span>
          <span class="menu-sub">${esc(r.workspaceName || '')} · ${r.status === 'running' ? `${relTime(r.startedAt)} 시작` : `${relTime(r.finishedAt || r.startedAt)} 종료`}</span>
        </button>`).join('')}
    </div>`;
}

$('runsPicker').addEventListener('click', (e) => {
  if (e.target.closest('#runsBtn')) return $('runsMenu').classList.toggle('hidden');
  const item = e.target.closest('[data-runkey]');
  if (item) { $('runsMenu').classList.add('hidden'); openDetail(item.dataset.runkey); }
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('#runsPicker')) $('runsMenu')?.classList.add('hidden');
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) pollRuns(); });
pollRuns();
