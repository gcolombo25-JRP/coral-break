import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const SUPABASE_SCHEMA = 'coral_break' as const;

const rawUrl = import.meta.env.VITE_SUPABASE_URL?.trim() ?? '';
const rawAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() ?? '';

const isPlaceholder = (value: string): boolean =>
  !value ||
  value.includes('YOUR_PROJECT_REF') ||
  value.includes('YOUR_SUPABASE_ANON_PUBLIC_KEY');

export const isSupabaseConfigured: boolean =
  !isPlaceholder(rawUrl) && !isPlaceholder(rawAnonKey);

/**
 * 공용 Supabase 프로젝트 내에서 `coral_break` 스키마로 완전 격리된 클라이언트.
 * 환경 변수가 아직 설정되지 않았거나 플레이스홀더 상태이면 `null`을 반환해
 * 로컬 플레이(localStorage 최고 기록)가 오류 없이 동작하도록 합니다.
 */
export const supabase: SupabaseClient<any, typeof SUPABASE_SCHEMA> | null = isSupabaseConfigured
  ? createClient(rawUrl, rawAnonKey, {
      db: {
        schema: SUPABASE_SCHEMA,
      },
      auth: {
        persistSession: false,
      },
    })
  : null;
