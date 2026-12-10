// 이슈 본문 추출: 기본 "설명" 외에 프로젝트마다 쓰는 여러 줄 텍스트 사용자 정의 필드까지 모음
// (예: 설명(상세), 설명(Bug), 회의록 …)

const CACHE_MS = 60 * 60 * 1000;
let cache = null;

async function richTextFields(jira) {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.fields;
  const list = await jira('/rest/api/3/field');
  const fields = new Map(
    list
      .filter((f) => f.id === 'description' || f.id === 'environment' || f.schema?.custom?.endsWith(':textarea'))
      .map((f) => [f.id, f.name]),
  );
  cache = { at: Date.now(), fields };
  return fields;
}

// 이 이슈의 편집 화면에 있는 필드 ID (실패하면 null → 거르지 않음)
export async function screenFields(jira, key) {
  try {
    const meta = await jira(`/rest/api/3/issue/${key}/editmeta`);
    return new Set(Object.keys(meta.fields || {}));
  } catch {
    return null;
  }
}

const hasText = (html) => html && html.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim().length > 0;

// expand=renderedFields 로 받은 이슈에서 내용이 있는 텍스트 필드만 [{ id, name, html }] 로 반환
// screenPromise: 미리 시작해 둔 screenFields() 결과 (이슈 조회와 동시에 받으려고)
export async function issueSections(jira, issue, screenPromise) {
  const [fields, onScreen] = await Promise.all([richTextFields(jira), screenPromise || screenFields(jira, issue.key)]);
  const rendered = issue.renderedFields || {};
  const sections = [];
  for (const [id, name] of fields) {
    // 이슈 화면에 없는 필드는 다른 유형용 템플릿 기본값이라 제외
    if (onScreen && !onScreen.has(id)) continue;
    if (hasText(rendered[id])) sections.push({ id, name: id === 'description' ? '설명' : name, html: rendered[id] });
  }
  // 기본 설명을 맨 앞에
  return sections.sort((a, b) => (b.id === 'description') - (a.id === 'description'));
}
