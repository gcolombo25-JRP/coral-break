import { supabase, isSupabaseConfigured } from '../lib/supabase';
import type { BoardSkinId } from '../types/game';

export interface ScoreRecord {
  id: string;
  player_name: string;
  score: number;
  distance_m: number;
  barrel_count: number;
  shells_collected: number;
  wave_set: number;
  board_skin: BoardSkinId;
  created_at: string;
}

export interface SubmitScoreInput {
  playerName: string;
  score: number;
  distance: number;
  barrelCount: number;
  shellsCollected: number;
  waveSet: number;
  boardSkin: BoardSkinId;
}

export async function fetchTopScores(limit = 5): Promise<ScoreRecord[]> {
  if (!supabase || !isSupabaseConfigured) return [];

  const { data, error } = await supabase
    .from('scores')
    .select(
      'id, player_name, score, distance_m, barrel_count, shells_collected, wave_set, board_skin, created_at'
    )
    .order('score', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    console.warn('[coral_break] 리더보드 조회 실패:', error.message);
    return [];
  }

  return (data ?? []) as ScoreRecord[];
}

export async function submitScore(input: SubmitScoreInput): Promise<boolean> {
  if (!supabase || !isSupabaseConfigured) return false;

  const cleanName = input.playerName.trim().slice(0, 20) || 'Surfer';

  const { error } = await supabase.from('scores').insert({
    player_name: cleanName,
    score: Math.max(0, Math.round(input.score)),
    distance_m: Math.max(0, Math.round(input.distance)),
    barrel_count: Math.max(0, Math.round(input.barrelCount)),
    shells_collected: Math.max(0, Math.round(input.shellsCollected)),
    wave_set: Math.min(10, Math.max(1, Math.round(input.waveSet))),
    board_skin: input.boardSkin,
  });

  if (error) {
    console.warn('[coral_break] 점수 등록 실패:', error.message);
    return false;
  }

  return true;
}
