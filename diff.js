// git diff 출력 → 화면에 그리기 쉬운 파일별 구조로 변환

const MAX_LINES_PER_FILE = 2000;
const MAX_LINES_TOTAL = 10000;

const stripPrefix = (p) => p.replace(/\t$/, '').replace(/^"(.*)"$/, '$1').replace(/^[ab]\//, '');

// 반환: [{ path, oldPath, status, binary, added, deleted, truncated, lines: [{ t, o, n, s }] }]
//   t: 'hunk' | 'add' | 'del' | 'ctx' | 'note',  o / n: 이전 / 새 줄 번호,  s: 내용
export function parseDiff(text) {
  const files = [];
  let file = null;
  let total = 0;
  let oldLeft = 0, newLeft = 0; // 현재 hunk에 남은 줄 수. 내용이 "--- " 로 시작해도 헤더로 착각하지 않게 함
  let o = 0, n = 0;

  const push = (line) => {
    if (file.lines.length >= MAX_LINES_PER_FILE || total >= MAX_LINES_TOTAL) { file.truncated = true; return; }
    file.lines.push(line);
    total++;
  };

  for (const line of text.split('\n')) {
    if (file && (oldLeft > 0 || newLeft > 0)) {
      const s = line.slice(1);
      if (line[0] === '+') { file.added++; newLeft--; push({ t: 'add', n: n++, s }); continue; }
      if (line[0] === '-') { file.deleted++; oldLeft--; push({ t: 'del', o: o++, s }); continue; }
      if (line[0] === '\\') { push({ t: 'note', s: '파일 끝에 줄바꿈 없음' }); continue; }
      oldLeft--; newLeft--;
      push({ t: 'ctx', o: o++, n: n++, s });
      continue;
    }
    if (line.startsWith('diff --git ')) {
      // 이름이 바뀌지 않은 경우 "a/경로 b/경로" 의 양쪽 길이가 같음 (아래 헤더에서 더 정확한 값으로 덮어씀)
      const names = line.slice('diff --git '.length);
      const path = stripPrefix(names.slice((names.length + 1) / 2));
      file = { path, oldPath: null, status: 'modified', binary: false, added: 0, deleted: 0, truncated: false, lines: [] };
      files.push(file);
      continue;
    }
    if (!file) continue;
    const hunk = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
    if (hunk) {
      o = Number(hunk[1]); oldLeft = Number(hunk[2] ?? 1);
      n = Number(hunk[3]); newLeft = Number(hunk[4] ?? 1);
      push({ t: 'hunk', s: line });
    } else if (line[0] === '\\') push({ t: 'note', s: '파일 끝에 줄바꿈 없음' });
    else if (line.startsWith('new file mode')) file.status = 'added';
    else if (line.startsWith('deleted file mode')) file.status = 'deleted';
    else if (line.startsWith('rename from ')) { file.status = 'renamed'; file.oldPath = stripPrefix(line.slice(12)); }
    else if (line.startsWith('rename to ')) file.path = stripPrefix(line.slice(10));
    else if (line.startsWith('Binary files ')) file.binary = true;
    else if (line.startsWith('+++ ') && line !== '+++ /dev/null') file.path = stripPrefix(line.slice(4));
  }
  return files;
}
