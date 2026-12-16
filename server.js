import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeRouter } from './claude.js';
import { issueSections, screenFields } from './issue-content.js';

const { JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN, PORT = 4000 } = process.env;

if (!JIRA_BASE_URL || !JIRA_EMAIL || !JIRA_API_TOKEN) {
  console.error('[설정 오류] .env 파일에 JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN 을 채워주세요.');
  process.exit(1);
}

const baseUrl = JIRA_BASE_URL.replace(/\/+$/, '');
const authHeader = 'Basic ' + Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString('base64');

async function jira(pathname, params = {}, { method = 'GET', body } = {}) {
  const url = new URL(baseUrl + pathname);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }
  const res = await fetch(url, {
    signal: AbortSignal.timeout(20000),
    method,
    headers: {
      Authorization: authHeader,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  }).catch((e) => {
    // 응답 자체를 못 받은 경우 (네트워크, VPN, DNS, 타임아웃)
    const cause = e.cause?.code || e.cause?.message || e.name;
    const err = new Error(`Jira 서버에 연결하지 못했어요 (네트워크/VPN 확인): ${cause}`);
    err.status = 502;
    err.network = true;
    throw err;
  });
  if (!res.ok) {
    const body = await res.text();
    const err = new Error(`Jira API ${res.status}: ${body.slice(0, 500)}`);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

// 첨부파일처럼 JSON이 아닌 응답을 그대로 받을 때 (리다이렉트는 따라감)
async function jiraRaw(pathname) {
  const res = await fetch(baseUrl + pathname, {
    headers: { Authorization: authHeader },
    redirect: 'follow',
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) {
    const err = new Error(`Jira 첨부파일 ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res;
}

// 렌더링된 HTML 속 Jira 첨부 이미지 주소 → 로컬 프록시 주소 (/api/attachments/:id)
function proxyAttachments(html) {
  if (!html) return html;
  const base = baseUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const attUrl = new RegExp(`(?:${base})?/(?:rest/api/[23]/attachment/(?:content|thumbnail)/|secure/(?:attachment|thumbnail)/)(\\d+)[^"']*`, 'g');
  return html
    .replace(attUrl, (_, id) => `/api/attachments/${id}`);
}

const ISSUE_FIELDS = [
  'summary', 'status', 'priority', 'issuetype', 'project',
  'duedate', 'created', 'updated', 'reporter', 'assignee', 'labels', 'parent',
].join(',');

const DEFAULT_JQL = 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC';

const app = express();
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 이 서버는 내 컴퓨터의 코드를 수정하는 Claude를 실행할 수 있으므로 localhost 요청만 받음
// (다른 사이트가 DNS 리바인딩으로 접근하는 것도 Host 헤더로 차단)
app.use((req, res, next) => {
  const host = (req.headers.host || '').replace(/:\d+$/, '');
  if (host !== 'localhost' && host !== '127.0.0.1') return res.status(403).send('localhost 에서만 접속할 수 있어요');
  next();
});
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/i;
function checkKey(req, res, next) {
  if (!ISSUE_KEY.test(req.params.key)) return res.status(400).json({ error: '잘못된 이슈 키' });
  next();
}

// 로그인 사용자 정보
app.get('/api/me', async (req, res, next) => {
  try {
    const me = await jira('/rest/api/3/myself');
    res.json({
      accountId: me.accountId,
      displayName: me.displayName,
      avatarUrl: me.avatarUrls?.['48x48'],
      baseUrl,
    });
  } catch (e) { next(e); }
});

// 이슈 목록 (JQL, 페이지를 모두 따라가며 최대 1000건)
app.get('/api/issues', async (req, res, next) => {
  try {
    const jql = (req.query.jql || DEFAULT_JQL).toString();
    const issues = [];
    let nextPageToken;
    do {
      const page = await jira('/rest/api/3/search/jql', {
        jql,
        fields: ISSUE_FIELDS,
        maxResults: 100,
        nextPageToken,
      });
      issues.push(...page.issues);
      nextPageToken = page.isLast ? undefined : page.nextPageToken;
    } while (nextPageToken && issues.length < 1000);

    res.json({
      jql,
      issues: issues.map((i) => ({
        key: i.key,
        summary: i.fields.summary,
        status: i.fields.status?.name,
        statusCategory: i.fields.status?.statusCategory?.key, // new | indeterminate | done
        priority: i.fields.priority?.name,
        priorityIcon: i.fields.priority?.iconUrl,
        type: i.fields.issuetype?.name,
        typeIcon: i.fields.issuetype?.iconUrl,
        project: i.fields.project?.key,
        projectName: i.fields.project?.name,
        duedate: i.fields.duedate,
        created: i.fields.created,
        updated: i.fields.updated,
        reporter: i.fields.reporter?.displayName,
        reporterAvatar: i.fields.reporter?.avatarUrls?.['24x24'],
        assignee: i.fields.assignee?.displayName,
        assigneeAvatar: i.fields.assignee?.avatarUrls?.['24x24'],
        labels: i.fields.labels || [],
        parent: i.fields.parent ? { key: i.fields.parent.key, summary: i.fields.parent.fields?.summary } : null,
      })),
    });
  } catch (e) { next(e); }
});

// 이슈 상세 (설명, 댓글)
app.get('/api/issues/:key', checkKey, async (req, res, next) => {
  try {
    const key = req.params.key;
    const screenPromise = screenFields(jira, key);
    // 하위 이슈 (하위 작업 + 에픽에 속한 이슈). 실패해도 상세는 보여줌
    const childrenPromise = jira('/rest/api/3/search/jql', {
      jql: `parent = ${key} ORDER BY created ASC`, fields: 'summary,status,assignee,issuetype', maxResults: 100,
    }).then((p) => p.issues.map((c) => ({
      key: c.key,
      summary: c.fields.summary,
      status: c.fields.status?.name,
      statusCategory: c.fields.status?.statusCategory?.key,
      type: c.fields.issuetype?.name,
      assignee: c.fields.assignee?.displayName || null,
    })), () => null);
    childrenPromise.catch(() => {});
    const i = await jira(`/rest/api/3/issue/${key}`, { expand: 'renderedFields' });
    const p = i.fields.parent;
    res.json({
      key: i.key,
      updated: i.fields.updated,
      summary: i.fields.summary,
      status: i.fields.status?.name,
      statusCategory: i.fields.status?.statusCategory?.key,
      projectName: i.fields.project?.name,
      reporter: i.fields.reporter?.displayName,
      reporterAvatar: i.fields.reporter?.avatarUrls?.['24x24'],
      assignee: i.fields.assignee?.displayName,
      assigneeAvatar: i.fields.assignee?.avatarUrls?.['24x24'],
      parent: p ? {
        key: p.key, summary: p.fields?.summary, type: p.fields?.issuetype?.name,
        status: p.fields?.status?.name, statusCategory: p.fields?.status?.statusCategory?.key,
      } : null,
      children: await childrenPromise,
      sections: (await issueSections(jira, i, screenPromise)).map((s) => ({ ...s, html: proxyAttachments(s.html) })),
      comments: (i.renderedFields?.comment?.comments || []).map((c, idx) => {
        const raw = i.fields.comment?.comments?.[idx];
        return {
          author: raw?.author?.displayName,
          authorAvatar: raw?.author?.avatarUrls?.['48x48'] || null,
          created: raw?.created,
          updated: raw?.updated,
          bodyHtml: proxyAttachments(c.body),
        };
      }),
    });
  } catch (e) { next(e); }
});

// 최근 내 담당 이슈에 다른 사람이 단 댓글과 바꾼 상태. 내가 마지막으로 손댄 뒤의 것만 (그 전 것은 이미 본 것으로 침)
const NEWS_DAYS = 30;
let myId = null;
app.get('/api/news', async (req, res, next) => {
  try {
    myId ||= (await jira('/rest/api/3/myself')).accountId;
    const from = Date.now() - NEWS_DAYS * 24 * 60 * 60 * 1000;
    const out = {};
    let nextPageToken;
    do {
      const page = await jira('/rest/api/3/search/jql', {
        jql: `assignee = currentUser() AND updated >= -${NEWS_DAYS}d ORDER BY updated DESC`,
        fields: 'comment',
        expand: 'changelog',
        maxResults: 100,
        nextPageToken,
      });
      for (const i of page.issues) {
        const comments = (i.fields.comment?.comments || []).map((c) => ({ type: 'comment', at: c.created, author: c.author }));
        const changes = (i.changelog?.histories || []).map((h) => {
          const s = h.items.find((x) => x.field === 'status');
          return { type: s ? 'status' : 'other', at: h.created, author: h.author, from: s?.fromString, to: s?.toString };
        });
        const events = [...comments, ...changes].map((e) => ({ ...e, ms: Date.parse(e.at) })).sort((a, b) => a.ms - b.ms);
        const mineAt = events.findLast((e) => e.author?.accountId === myId)?.ms || 0;
        const list = events.filter((e) => e.type !== 'other' && e.ms > Math.max(mineAt, from));
        if (list.length) {
          out[i.key] = list.map((e) => ({ type: e.type, at: new Date(e.ms).toISOString(), by: e.author?.displayName, from: e.from, to: e.to }));
        }
      }
      nextPageToken = page.isLast ? undefined : page.nextPageToken;
    } while (nextPageToken);
    res.json(out);
  } catch (e) { next(e); }
});

// 첨부파일 프록시: 브라우저 대신 토큰으로 받아서 전달
app.get('/api/attachments/:id', async (req, res, next) => {
  try {
    if (!/^\d+$/.test(req.params.id)) return res.status(400).end();
    const r = await jiraRaw(`/rest/api/3/attachment/content/${req.params.id}`);
    res.set('Content-Type', r.headers.get('content-type') || 'application/octet-stream');
    res.set('Cache-Control', 'private, max-age=3600');
    res.set('X-Content-Type-Options', 'nosniff');
    // HTML/SVG 같은 첨부가 이 사이트 권한으로 실행되지 않게 차단
    res.set('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox");
    const len = r.headers.get('content-length');
    if (len) res.set('Content-Length', len);
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch (e) { next(e); }
});

// 현재 이슈에서 가능한 상태 전환 목록
app.get('/api/issues/:key/transitions', checkKey, async (req, res, next) => {
  try {
    const data = await jira(`/rest/api/3/issue/${req.params.key}/transitions`);
    res.json(data.transitions.map((t) => ({
      id: t.id,
      name: t.name,
      to: t.to?.name,
      toCategory: t.to?.statusCategory?.key,
      hasScreen: !!t.hasScreen,
    })));
  } catch (e) { next(e); }
});

// 상태 전환 실행 후 바뀐 상태를 돌려줌
app.post('/api/issues/:key/transitions', checkKey, async (req, res, next) => {
  try {
    const id = String(req.body?.id ?? '');
    if (!/^\d+$/.test(id)) return res.status(400).json({ error: '잘못된 전환 ID' });
    const key = req.params.key;
    await jira(`/rest/api/3/issue/${key}/transitions`, {}, { method: 'POST', body: { transition: { id } } });
    const i = await jira(`/rest/api/3/issue/${key}`, { fields: 'status,updated' });
    await noteStatus(key, i.fields.status);
    res.json({
      key,
      status: i.fields.status?.name,
      statusCategory: i.fields.status?.statusCategory?.key,
      updated: i.fields.updated,
    });
  } catch (e) { next(e); }
});

// 내 담당 이슈 전체(완료 포함)의 프로젝트, 상태, 등록/완료 월 (10분 캐시). 프로젝트 목록과 처리 현황에 사용
// 하위 이슈도 담당자가 나면 포함됨. 하위 작업은 항상 상위 이슈와 같은 프로젝트
let mine = null; // { at, promise: Map<이슈키, { project, name, summary, status, duedate, category, created, resolved }> }
function myIssues(fresh = false) {
  if (!fresh && mine && Date.now() - mine.at < 10 * 60 * 1000) return mine.promise;
  const entry = { at: Date.now(), promise: fetchMyIssues() };
  entry.promise.catch(() => { if (mine === entry) mine = null; });
  mine = entry;
  return entry.promise;
}
async function fetchMyIssues() {
  const map = new Map();
  let nextPageToken;
  do {
    const page = await jira('/rest/api/3/search/jql', {
      jql: 'assignee = currentUser() ORDER BY created DESC',
      fields: 'summary,project,status,duedate,created,resolutiondate,statuscategorychangedate',
      maxResults: 100,
      nextPageToken,
    });
    for (const { key, fields: f } of page.issues) {
      const category = f.status?.statusCategory?.key;
      map.set(key, {
        project: f.project.key,
        name: f.project.name,
        summary: f.summary,
        status: f.status?.name,
        duedate: f.duedate,
        category,
        created: f.created?.slice(0, 7),
        // 해결 날짜를 남기지 않는 워크플로도 있어서, 없으면 완료 상태로 바뀐 날짜 사용
        resolved: category === 'done' ? (f.resolutiondate || f.statuscategorychangedate)?.slice(0, 7) : undefined,
      });
    }
    nextPageToken = page.isLast ? undefined : page.nextPageToken;
  } while (nextPageToken && map.size < 5000);
  return map;
}
// 여기서 상태를 바꾸면 다시 조회하지 않고 캐시에 바로 반영 (Jira 검색 결과는 조금 늦게 바뀜)
async function noteStatus(key, { name, statusCategory } = {}) {
  const category = statusCategory?.key;
  const i = (await mine?.promise.catch(() => null))?.get(key.toUpperCase());
  if (!i || !category) return;
  i.status = name;
  if (i.category === category) return;
  const d = new Date();
  i.category = category;
  i.resolved = category === 'done' ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` : undefined;
}

app.get('/api/projects', async (req, res, next) => {
  try {
    const map = new Map();
    for (const i of (await myIssues()).values()) {
      const e = map.get(i.project) || { key: i.project, name: i.name, total: 0, open: 0 };
      e.total++;
      if (i.category !== 'done') e.open++;
      map.set(i.project, e);
    }
    res.json([...map.values()]);
  } catch (e) { next(e); }
});

// 마감일이 있는 미완료 이슈 (마감 빠른 순)
app.get('/api/due', async (req, res, next) => {
  try {
    res.json([...await myIssues()].filter(([, i]) => i.duedate && i.category !== 'done')
      .map(([key, i]) => ({ key, summary: i.summary, project: i.project, status: i.status, statusCategory: i.category, duedate: i.duedate }))
      .sort((a, b) => a.duedate.localeCompare(b.duedate)));
  } catch (e) { next(e); }
});

// 프로젝트별 처리 현황: 상태별 건수와 월별 등록/완료 건수
app.get('/api/stats', async (req, res, next) => {
  try {
    const map = new Map();
    const add = (o, k) => { if (k) o[k] = (o[k] || 0) + 1; };
    for (const i of (await myIssues(req.query.fresh === '1')).values()) {
      const e = map.get(i.project) || { key: i.project, counts: {}, created: {}, resolved: {} };
      add(e.counts, i.category);
      add(e.created, i.created);
      add(e.resolved, i.resolved);
      map.set(i.project, e);
    }
    res.json([...map.values()]);
  } catch (e) { next(e); }
});

app.use('/api', claudeRouter({ jira, jiraRaw, noteStatus, dataDir: path.join(__dirname, 'data') }));

app.use((err, req, res, _next) => {
  console.error(err.message);
  res.status(err.status && err.status < 600 ? err.status : 500).json({ error: err.message });
});

app.listen(PORT, '127.0.0.1', () => {
  console.log(`Jira Dashboard: http://localhost:${PORT}`);
});
