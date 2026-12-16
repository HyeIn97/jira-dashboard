// 새 소식: 마지막으로 상세를 본 뒤 다른 사람이 단 댓글과 바꾼 상태
// 읽은 시각은 이 브라우저에 저장. 최근 30일 소식만 다룸 (서버의 NEWS_DAYS)
const NEWS_FIRST_DAYS = 7; // 처음 쓸 때는 기록이 없으므로 최근 7일만 새 소식으로 봄
const news = {
  data: {}, // 이슈 키 → [{ type: 'comment' | 'status', at, by, from?, to? }] 오래된 순
  error: '',
  seq: 0,
  hold: new Set(), // '새 소식' 탭을 보는 동안에는 읽은 이슈도 목록에 남겨 둠
  seen: readSeen(),
};

function readSeen() {
  try {
    const s = JSON.parse(localStorage.getItem('newsSeen'));
    if (s?.since && s.keys) return s;
  } catch { /* 깨진 값이면 새로 시작 */ }
  const s = { since: Date.now() - NEWS_FIRST_DAYS * 86400000, keys: {} };
  localStorage.setItem('newsSeen', JSON.stringify(s));
  return s;
}
function saveSeen(marks) {
  const s = readSeen(); // 다른 탭에서 읽은 기록과 합침
  for (const [key, at] of Object.entries(marks)) s.keys[key] = Math.max(at, s.keys[key] || 0);
  for (const [key, at] of Object.entries(s.keys)) if (at < Date.now() - 40 * 86400000) delete s.keys[key];
  localStorage.setItem('newsSeen', JSON.stringify(s));
  news.seen = s;
}

async function loadNews() {
  const seq = ++news.seq;
  try {
    const data = await api('/api/news');
    if (seq !== news.seq) return;
    news.data = data;
    news.error = '';
  } catch (e) {
    if (seq !== news.seq) return;
    news.error = e.message;
  }
  if (state.issues.length) render();
}

function newsOf(key) {
  const after = Math.max(news.seen.since, news.seen.keys[key] || 0);
  return (news.data[key] || []).filter((e) => Date.parse(e.at) > after);
}
const hasNews = (i) => newsOf(i.key).length > 0;

// 상세를 열어 내용을 본 시점까지 읽음 처리. 이슈의 수정 시각은 실제 댓글/변경보다 조금 이르게 기록되어 1초 여유를 둠
function markSeen(key, updated) {
  const had = newsOf(key).length;
  saveSeen({ [key]: Date.parse(updated) + 1000 });
  if (had && newsOf(key).length !== had) render();
}
function markAllSeen(issues) {
  saveSeen(Object.fromEntries(issues.filter(hasNews).map((i) => [i.key, Date.parse(newsOf(i.key).at(-1).at)])));
  news.hold.clear();
  state.quick = '';
  render();
}

// 목록에 표시할 문구: "새 댓글 2 · 진행 중 → 해결됨"
function newsEl(i) {
  const list = newsOf(i.key);
  if (!list.length) return '';
  const comments = list.filter((e) => e.type === 'comment').length;
  const moves = list.filter((e) => e.type === 'status');
  const from = moves[0]?.from, last = moves.at(-1);
  const text = [
    comments && `새 댓글 ${comments}`,
    last && (from === last.to ? `상태 변경됨` : `${from} → ${last.to}`),
  ].filter(Boolean).join(' · ');
  const tip = list.map((e) => `${e.by || '자동 변경'} ${e.type === 'comment' ? '댓글' : `${e.from} → ${e.to}`} (${relTime(e.at)})`).join('\n');
  return `<span class="news" title="${esc(tip)}">${esc(text)}</span>`;
}

window.addEventListener('storage', (e) => {
  if (e.key !== 'newsSeen') return;
  news.seen = readSeen();
  if (state.issues.length) render();
});
