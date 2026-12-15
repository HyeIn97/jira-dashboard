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
}

const currentWs = () => cl.workspaces.find((w) => w.id === cl.currentWs);

function setCurrentWs(id) {
  cl.currentWs = id;
  localStorage.setItem('currentWs', id);
  renderWsPicker();
  if (cl.mode === 'form') renderClaude();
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
      <button class="menu-item" data-wsact="pick">+ Finder에서 폴더 추가</button>
      ${cur ? `<button class="menu-item danger" data-wsact="remove">"${esc(cur.name)}" 목록에서 빼기</button>` : ''}
    </div>`;
}

$('wsPicker').addEventListener('click', async (e) => {
  if (e.target.closest('#wsBtn')) return $('wsMenu').classList.toggle('hidden');
  const item = e.target.closest('[data-ws]');
  if (item) { setCurrentWs(item.dataset.ws); toast(`작업 폴더: ${currentWs()?.name}`); return; }
  const act = e.target.closest('[data-wsact]')?.dataset.wsact;
  try {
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

function renderForm(box) {
  const cur = currentWs();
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
    <label class="cl-field"><span>추가 지시 <span class="hint">(선택)</span></span>
      <textarea id="clInstr" rows="3" placeholder="예: UI는 건드리지 말고 API 응답 처리만 고쳐줘"></textarea>
    </label>
    <p class="cl-note">브랜치 <code>feature/${esc(cl.key)}</code>에서 작업하고 로컬에 커밋까지만 해요. push는 하지 않아요.</p>
    <div class="cl-actions"><button class="btn small primary" data-act="start" ${cur ? '' : 'disabled'}>시작</button></div>`;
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
function conversation(r) {
  const log = r.log || [];
  if (!log.some((e) => e.type === 'user')) {
    return r.resultText ? `<div class="msg-claude">${esc(r.resultText)}</div>` : '';
  }
  const out = [];
  let lastText = null;
  const flush = () => { if (lastText) out.push(`<div class="msg-claude">${esc(lastText)}</div>`); lastText = null; };
  for (const e of log) {
    if (e.type === 'user') { flush(); out.push(`<div class="msg-user">${esc(e.text)}</div>`); }
    if (e.type === 'text') lastText = e.text;
  }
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
      e.target.disabled = true;
      const run = await api('/api/runs', { key: cl.key, workspaceId, instruction: $('clInstr').value });
      showRun(run.id);
    }
    if (act === 'continue') {
      const message = $('clFollow').value.trim();
      if (!message) return;
      e.target.disabled = true;
      await api(`/api/runs/${encodeURIComponent(cl.run.id)}/continue`, { message });
      showRun(cl.run.id);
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
