-- =============================================================================
-- CORAL BREAK (3D Surfing & Barrel Riding) — Isolated Supabase Schema
-- =============================================================================
-- 주의: 공용 Supabase 프로젝트의 기존 스키마(public, chef_pop, lett_100, korshort)는
-- 건드리지 않고, 본 프로젝트 전용 스키마(coral_break)에만 오브젝트를 생성합니다.
--
-- 적용 후 필수 확인:
-- Supabase Dashboard > Settings > API > Exposed schemas 에 `coral_break` 를 추가해야
-- 클라이언트(@supabase/supabase-js)에서 해당 스키마에 접근할 수 있습니다.
-- =============================================================================

create schema if not exists coral_break;

grant usage on schema coral_break to anon, authenticated, service_role;

-- 리더보드 점수 기록 테이블
create table if not exists coral_break.scores (
  id uuid primary key default gen_random_uuid(),
  player_name text not null default 'Surfer'
    check (char_length(player_name) between 1 and 20),
  score integer not null check (score >= 0 and score <= 5000000),
  distance_m integer not null default 0 check (distance_m >= 0),
  barrel_count integer not null default 0 check (barrel_count >= 0),
  shells_collected integer not null default 0 check (shells_collected >= 0),
  wave_set smallint not null default 1 check (wave_set between 1 and 10),
  board_skin text not null default 'coral'
    check (board_skin in ('coral', 'mint', 'lagoon', 'sunburst')),
  created_at timestamptz not null default now()
);

create index if not exists scores_leaderboard_idx
  on coral_break.scores (score desc, created_at desc);

-- 테이블 권한 (최소 권한 원칙: anon/authenticated는 조회/추가만 허용)
grant select, insert on table coral_break.scores to anon, authenticated;
grant all on table coral_break.scores to service_role;

-- RLS (Row Level Security) 활성화
alter table coral_break.scores enable row level security;

-- 기존 정책 재실행 안전성 보장
drop policy if exists "coral_break_scores_select_public" on coral_break.scores;
drop policy if exists "coral_break_scores_insert_public" on coral_break.scores;

-- 공개 리더보드 조회 정책
create policy "coral_break_scores_select_public"
  on coral_break.scores
  for select
  to anon, authenticated
  using (true);

-- 공개 점수 등록 정책 (기본 유효성 검증 포함)
create policy "coral_break_scores_insert_public"
  on coral_break.scores
  for insert
  to anon, authenticated
  with check (
    score >= 0
    and score <= 5000000
    and distance_m >= 0
    and barrel_count >= 0
    and char_length(trim(player_name)) between 1 and 20
  );
