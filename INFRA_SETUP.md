# CORAL BREAK — 인프라 표준 설정 가이드

이 문서는 **Git / GitHub · Supabase(전용 스키마 격리) · Cloudflare Pages** 표준 구성을 요약합니다.

## 1. 프로젝트 기본 정보
- **프로젝트명**: `CoralBreak` (`CORAL BREAK`)
- **기술 스택**: Vite + TypeScript + React 19 + Three.js + `@supabase/supabase-js`
- **전용 Supabase 스키마**: `coral_break`
- **GitHub 원격 저장소**: `https://github.com/gcolombo25-JRP/coral-break.git` (기본 브랜치: `main`)
- **Cloudflare Pages 예상 URL**: `https://coral-break.pages.dev`
- **Windows PowerShell 참고**: `npm` 대신 `npm.cmd`를 사용합니다.

## 2. 로컬 실행
```powershell
# Windows PowerShell
npm.cmd install
npm.cmd run dev
```

```bash
# macOS / Linux
npm install
npm run dev
```

## 3. Supabase 설정 (공용 프로젝트 + 스키마 격리)
1. Supabase Dashboard > **SQL Editor**에서 [`supabase/schema.sql`](./supabase/schema.sql)을 실행합니다.
   - 기존 스키마(`public`, `chef_pop`, `lett_100`, `korshort`)를 건드리지 않고 `coral_break` 스키마만 생성합니다.
   - `coral_break.scores` 테이블에 RLS 활성화 및 `select`/`insert` 정책만 명시되어 있습니다.
2. Supabase Dashboard > **Settings > API > Exposed schemas**에 `coral_break`를 추가합니다.
3. `.env.example`을 복사해 `.env.local`을 만들고 실제 값을 입력합니다 (`.env.local`은 Git에 커밋되지 않습니다).
   ```env
   VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
   VITE_SUPABASE_ANON_KEY=YOUR_SUPABASE_ANON_PUBLIC_KEY
   ```

## 4. Cloudflare Pages 자동 배포
1. Cloudflare Dashboard > **Workers & Pages > Create > Pages > Connect to Git**
2. 저장소 `gcolombo25-JRP/coral-break`, 브랜치 `main` 연결
3. 빌드 설정:
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
4. **Settings > Environment variables** 등록:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
5. 저장 후 배포 시 `https://coral-break.pages.dev`에서 실행됩니다.

## 5. GitHub 푸시 (로컬 PC 기준)
```powershell
git init -b main
git add .
git commit -m "chore: configure Git, Supabase coral_break schema, and Cloudflare Pages"
git remote add origin https://github.com/gcolombo25-JRP/coral-break.git
git push -u origin main
```
