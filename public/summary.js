// 처리 현황: 담당 이슈 전체(완료 포함) 기준. 목록의 범위/필터와 무관하고 작업 폴더에 연결된 프로젝트만 따라감
const sm = {
  data: null, // [{ key, counts: {new, indeterminate, done}, created: {'2026-01': n}, resolved: {...} }]
  error: '',
  seq: 0,
  closed: localStorage.getItem('summaryClosed') === '1',
  table: false,
  due: [], // 마감일이 있는 미완료 이슈
  dueOpen: {}, // 펼친 칸: { soon, over }
  year: null, // 직접 고른 연도. null이면 이슈가 있는 가장 최근 연도
};

async function loadSummary(fresh = false) {
  const seq = ++sm.seq;
  $('summary').classList.add('loading');
  try {
    const data = await api('/api/stats' + (fresh ? '?fresh=1' : ''));
    if (seq !== sm.seq) return;
    const due = await api('/api/due'); // 위에서 새로 조회한 결과를 같이 씀
    if (seq !== sm.seq) return;
    sm.data = data;
    sm.due = due;
    sm.error = '';
  } catch (e) {
    if (seq !== sm.seq) return;
    sm.error = e.message;
  }
  $('summary').classList.remove('loading');
  renderSummary();
}

function summarize() {
  const scope = window.scopeProjects?.();
  const rows = scope ? sm.data.filter((p) => scope.includes(p.key)) : sm.data;
  const sum = (f) => rows.reduce((n, p) => n + (f(p) || 0), 0);
  const done = sum((p) => p.counts.done), doing = sum((p) => p.counts.indeterminate), todo = sum((p) => p.counts.new);
  const years = rows.flatMap((p) => [...Object.keys(p.created), ...Object.keys(p.resolved)]).map((m) => Number(m.slice(0, 4)));
  const first = Math.min(...years), last = Math.max(...years);
  const year = Math.min(Math.max(sm.year ?? last, first), last);
  const months = Array.from({ length: 12 }, (_, i) => {
    const id = `${year}-${String(i + 1).padStart(2, '0')}`;
    return { year, month: i + 1, created: sum((p) => p.created[id]), resolved: sum((p) => p.resolved[id]) };
  });
  return {
    scope, year, first, last, months, done, doing, todo, total: done + doing + todo,
  };
}

// 눈금이 정수로 떨어지는 축 최댓값
function axisMax(v) {
  for (let unit = 1; ; unit *= 10) for (const k of unit === 1 ? [2, 4, 6, 8, 10] : [2, 3, 4, 5, 6, 8, 10]) if (k * unit >= v) return k * unit;
}

function summaryChart(months) {
  const max = axisMax(Math.max(...months.map((m) => Math.max(m.created, m.resolved))));
  const bar = (cls, n) => `<i class="${cls}" style="height:${(n / max) * 100}%"></i>`;
  return `<div class="sm-plot">
    ${[max, max / 2, 0].map((v) => `<div class="sm-grid" style="bottom:${(v / max) * 100}%"><span>${v.toLocaleString()}</span></div>`).join('')}
    <div class="sm-cols">${months.map((m, i) => `
      <div class="sm-col" tabindex="0" role="img" data-i="${i}" aria-label="${m.year}년 ${m.month}월 등록 ${m.created}건, 완료 ${m.resolved}건">
        ${bar('c-reg', m.created)}${bar('c-done', m.resolved)}
        <span class="sm-x">${m.month}월</span>
      </div>`).join('')}</div>
    <div class="sm-tip hidden"></div>
  </div>`;
}

function summaryTable(months) {
  return `<div class="sm-table"><table>
    <thead><tr><th>월</th><th>등록</th><th>완료</th></tr></thead>
    <tbody>${[...months].reverse().map((m) => `<tr><td>${m.year}년 ${m.month}월</td><td>${m.created}</td><td>${m.resolved}</td></tr>`).join('')}</tbody>
  </table></div>`;
}

// ---------- 마감 챙길 이슈 ----------
const DUE_DAYS = 7, DUE_ROWS = 3;

function renderDue() {
  const box = $('dueBox');
  box.classList.toggle('hidden', !sm.data);
  if (!sm.data) return;
  const scope = window.scopeProjects?.();
  const list = sm.due.filter((i) => !scope || scope.includes(i.project)).map((i) => ({ ...i, n: daysUntil(i.duedate) }));
  const col = (id, title, items, empty) => {
    const open = sm.dueOpen[id];
    return `<div class="due-col ${id}">
      <h2>${title}<span class="n">${items.length}</span></h2>
      ${items.length ? '' : `<p class="due-empty">${empty}</p>`}
      ${(open ? items : items.slice(0, DUE_ROWS)).map((i) => `
        <button class="due-row" data-key="${esc(i.key)}" title="${esc(i.key)} · ${esc(i.status)}">
          <span class="due-when ${dueClass(i)}">${i.n > 3 ? `D-${i.n}` : esc(dueText(i))}</span>
          <span class="due-sum">${esc(i.summary)}</span>
          <span class="due-date">${esc(i.duedate.replaceAll('-', '.'))}</span>
        </button>`).join('')}
      ${items.length > DUE_ROWS ? `<button class="sm-link" data-due="${id}">${open ? '접기' : `${items.length - DUE_ROWS}건 더 보기`}</button>` : ''}
    </div>`;
  };
  box.innerHTML = col('soon', `${DUE_DAYS}일 이내 마감`, list.filter((i) => i.n >= 0 && i.n <= DUE_DAYS), '곧 마감되는 이슈가 없어요')
    + col('over', '마감 지남', list.filter((i) => i.n < 0).reverse(), '마감이 지난 이슈가 없어요'); // 최근에 지난 것부터
}

$('dueBox').addEventListener('click', (e) => {
  const more = e.target.closest('[data-due]');
  if (more) {
    sm.dueOpen[more.dataset.due] = !sm.dueOpen[more.dataset.due];
    renderDue();
    return document.querySelector(`#dueBox [data-due="${more.dataset.due}"]`)?.focus();
  }
  const row = e.target.closest('[data-key]');
  if (row) openDetail(row.dataset.key);
});

function renderSummary() {
  renderDue();
  $('overview').classList.toggle('side', !!sm.data && !sm.closed); // 접으면 높이가 안 맞으니 위아래로
  const box = $('summary');
  if (!sm.data) {
    box.innerHTML = sm.error
      ? `<div class="sm-head"><h2>처리 현황</h2><span class="sm-note">불러오지 못했어요: ${esc(sm.error)}</span><button class="sm-link" data-sm="retry">다시 시도</button></div>`
      : '<div class="sm-head"><h2>처리 현황</h2><span class="sm-note">완료된 이슈까지 불러오는 중…</span></div>';
    return;
  }
  const s = summarize();
  const pct = s.total ? Math.floor((s.done / s.total) * 100) : 0; // 남은 이슈가 있는데 100%로 보이지 않게 내림
  const parts = [['c-done', '완료', s.done], ['c-doing', '진행 중', s.doing], ['c-new', '할 일', s.todo]];
  box.innerHTML = `
    <div class="sm-head">
      <h2>처리 현황</h2>
      <span class="sm-note">${sm.closed && s.total ? `${s.total.toLocaleString()}건 중 ${s.done.toLocaleString()}건 완료 (${pct}%)` : `내 담당 이슈 전체 기간${s.scope ? ` · ${esc(s.scope.join(', '))}` : ''}`}${sm.error ? ' · 새로고침 실패' : ''}</span>
      <button class="sm-link" data-sm="toggle" aria-expanded="${!sm.closed}">${sm.closed ? '펼치기' : '접기'}</button>
    </div>
    ${sm.closed ? '' : !s.total ? '<p class="sm-empty">담당 이슈가 없어요</p>' : `
    <div class="sm-body">
      <div class="sm-total">
        <div class="sm-hero">${pct}%</div>
        <div class="sm-sub">총 ${s.total.toLocaleString()}건 중 <b>${s.done.toLocaleString()}건</b> 완료</div>
        <div class="sm-bar" role="img" aria-label="${parts.map(([, l, n]) => `${l} ${n}건`).join(', ')}">
          ${parts.filter(([, , n]) => n).map(([c, l, n]) => `<i class="${c}" style="flex-grow:${n}" title="${l} ${n.toLocaleString()}건"></i>`).join('')}
        </div>
        <ul class="sm-parts">${parts.map(([c, l, n]) => `<li><i class="${c}"></i>${l}<b>${n.toLocaleString()}</b></li>`).join('')}</ul>
      </div>
      <div class="sm-trend">
        <div class="sm-trend-head">
          <span class="sm-year">
            <button data-sm="prev" aria-label="이전 연도" ${s.year <= s.first ? 'disabled' : ''}>‹</button><b>${s.year}년</b><button data-sm="next" aria-label="다음 연도" ${s.year >= s.last ? 'disabled' : ''}>›</button>
          </span>
          <span class="sm-key"><i class="c-reg"></i>등록</span><span class="sm-key"><i class="c-done"></i>완료</span>
          <button class="sm-link" data-sm="table">${sm.table ? '그래프로 보기' : '표로 보기'}</button>
        </div>
        ${sm.table ? summaryTable(s.months) : summaryChart(s.months)}
      </div>
    </div>`}`;
}

function showSummaryTip(col) {
  const tip = document.querySelector('#summary .sm-tip');
  if (!tip) return;
  tip.classList.toggle('hidden', !col);
  if (!col) return;
  const m = summarize().months[col.dataset.i];
  tip.innerHTML = `<div>${m.year}년 ${m.month}월</div>
    <div><i class="c-reg"></i><b>${m.created}</b>등록</div><div><i class="c-done"></i><b>${m.resolved}</b>완료</div>`;
  const plot = tip.parentElement.getBoundingClientRect(), c = col.getBoundingClientRect();
  const x = c.left + c.width / 2 - plot.left, half = tip.offsetWidth / 2;
  tip.style.left = `${Math.min(Math.max(x, half), plot.width - half)}px`;
}

$('summary').addEventListener('click', (e) => {
  const act = e.target.closest('[data-sm]')?.dataset.sm;
  if (act === 'retry') return loadSummary();
  if (act === 'prev' || act === 'next') sm.year = summarize().year + (act === 'prev' ? -1 : 1);
  else if (act === 'table') sm.table = !sm.table;
  else if (act === 'toggle') {
    sm.closed = !sm.closed;
    localStorage.setItem('summaryClosed', sm.closed ? '1' : '');
  } else return;
  renderSummary();
  document.querySelector(`#summary [data-sm="${act}"]`)?.focus();
});
$('summary').addEventListener('pointerover', (e) => showSummaryTip(e.target.closest('.sm-col')));
$('summary').addEventListener('pointerleave', () => showSummaryTip(null));
$('summary').addEventListener('focusin', (e) => showSummaryTip(e.target.closest('.sm-col')));
$('summary').addEventListener('focusout', () => showSummaryTip(null));

renderSummary();
loadSummary();
