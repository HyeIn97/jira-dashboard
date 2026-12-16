# Jira Dashboard

내가 담당자인 Jira Cloud 이슈를 한 화면에서 관리하는 로컬 웹앱.
이슈를 고르면 Claude Code가 로컬 저장소에서 작업하고 커밋까지 해 주고, 결과를 확인한 뒤 버튼 하나로 Jira 상태를 바꿀 수 있어요.

## 기능
- 내 담당 이슈 목록 / 보드 보기, 검색, 필터(프로젝트·상태·우선순위·JQL)
- 처리 현황: 내 담당 이슈 전체의 처리율, 상태별 건수, 월별 등록 / 완료 그래프 (연도 이동, 표로 보기, 접기). 연결된 프로젝트가 있으면 그 프로젝트만 집계
- 새 소식: 마지막으로 상세를 본 뒤 다른 사람이 댓글을 달거나 상태를 바꾼 이슈에 점과 내용 표시, "새 소식" 탭으로 모아 보기 (최근 30일, 읽은 기록은 브라우저에 저장)
- 7일 이내 마감 / 마감 지난 이슈를 목록 위에 따로 표시 (누르면 상세 열기)
- 다른 탭이나 앱에 있다가 돌아오면 목록 자동 새로고침 (마지막 조회 후 1분이 지났을 때)
- 이슈 상세: 상위 / 하위 이슈(눌러서 이동, 뒤로 가기), 설명, 커스텀 텍스트 필드, 댓글(프로필 사진·말풍선), 첨부 이미지(크게 보기)
- 상태 변경 (Jira 워크플로 전환)
- Claude Code 자동 작업: `feature/<이슈키>` 브랜치에서 수정 → 로컬 커밋 → 코드 변경 내용 확인 → 대화로 추가 요청 → 확인 후 Jira 반영
- 상단 "Claude 작업" 메뉴에서 진행 중 / 최근 작업 확인, 작업이 끝나면 화면 알림(다른 탭이면 시스템 알림)

## 요구 사항
- Node.js 20.6 이상 (권장 24)
- Jira Cloud 계정과 API 토큰
- Claude 자동 작업을 쓰려면: [Claude Code](https://docs.claude.com/en/docs/claude-code) CLI (`claude` 명령)
- 작업 폴더를 Finder로 고르는 기능은 macOS 전용

## 실행
```bash
git clone https://github.com/HyeIn97/jira-dashboard.git
cd jira-dashboard
npm install
cp .env.example .env   # JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN 입력
npm start              # 코드 수정 시 자동 재시작: npm run dev
```
http://localhost:4000 접속

API 토큰은 https://id.atlassian.com/manage-profile/security/api-tokens 에서 발급해요.

## Claude 자동 작업
1. 메인 화면 검색창 옆 📁 버튼에서 작업 폴더(git 저장소)를 한 번 선택 — 브라우저에 기억
2. 같은 메뉴에서 폴더에 Jira 프로젝트를 연결하면 그 프로젝트의 이슈만 표시 ("전체 보기"로 전환 가능). 연결과 다른 폴더에서 작업을 시작하면 경고
3. 이슈 상세 → 기준 브랜치 선택(폴더별로 기억, 처음엔 원격 기본 브랜치) → "Claude로 작업 시작" → 기준 브랜치에서 `feature/<이슈키>` 브랜치를 만들고(이미 있으면 이어서) Claude Code를 헤드리스로 실행. 이슈 설명·댓글과 함께 상위 / 하위 이슈 정보도 맥락으로 전달
4. Claude가 코드 수정 → 빌드/테스트 → 로컬 커밋 (`<이슈키>: <변경 요약>`)
5. 결과(서식이 적용된 답변, 커밋, 코드 변경 내용)를 확인하고, 필요하면 대화로 이어서 요청. 코드를 바꾸지 않고 끝나면 그렇다고 안내
6. "Jira 반영"으로 상태 변경

안전 장치
- 작업 폴더에 커밋 안 된 변경이 있으면 시작하지 않음
- push, 브랜치 이동, reset / rebase / merge, `rm -rf` 는 항상 차단 — 원격 반영은 직접
- 상위 / 하위 이슈는 맥락 참고용으로만 전달하고, 그 이슈들의 작업은 하지 않도록 지시
- Claude가 쓸 수 있는 명령은 `claude.js` 의 `DEFAULT_ALLOWED_TOOLS` (폴더별로 `data/workspaces.json` 의 `allowedTools` 로 변경 가능)
- `claude` 가 PATH에 없으면 `.env` 에 `CLAUDE_BIN=/경로/claude` 지정

## 구조
- `server.js` — Express. Jira REST API 프록시 (토큰은 서버에만 존재)
- `issue-content.js` — 설명·커스텀 필드 등 이슈 본문 정리
- `claude.js` — 작업 폴더, Claude Code 실행, 실행 기록
- `diff.js` — git diff 결과를 화면용으로 변환
- `public/` — 빌드 없는 HTML/CSS/JS 프론트엔드

## 보안
- 서버는 `127.0.0.1` 에만 열리고 localhost 외 Host 요청은 거부
- `.env`(API 토큰)와 `data/`(작업 기록, 첨부 이미지)는 git에 올리지 않음 (`.gitignore`)

## 라이선스
MIT
