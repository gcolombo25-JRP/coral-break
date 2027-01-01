import type { BoardSkin, BoardSkinId } from '../types/game';

export const BOARD_SKINS: BoardSkin[] = [
  {
    id: 'coral',
    name: '코랄 선셋',
    deckPrimary: '#ff6b4a',
    deckSecondary: '#fff4e6',
    stripeColor: '#ffbe2e',
    finColor: '#0b3a48',
    swatch: 'linear-gradient(135deg, #ff6b4a 0%, #ffbe2e 100%)',
  },
  {
    id: 'mint',
    name: '민트 클래식',
    deckPrimary: '#1ec9b3',
    deckSecondary: '#f2fffe',
    stripeColor: '#065a6e',
    finColor: '#ff6b4a',
    swatch: 'linear-gradient(135deg, #1ec9b3 0%, #065a6e 100%)',
  },
  {
    id: 'lagoon',
    name: '라군 프로',
    deckPrimary: '#0ea5e9',
    deckSecondary: '#fefce8',
    stripeColor: '#ff5d73',
    finColor: '#0c4a6e',
    swatch: 'linear-gradient(135deg, #0ea5e9 0%, #ff5d73 100%)',
  },
  {
    id: 'sunburst',
    name: '골든 망고',
    deckPrimary: '#ffbf2e',
    deckSecondary: '#fffaf0',
    stripeColor: '#ff6b4a',
    finColor: '#087f8c',
    swatch: 'linear-gradient(135deg, #ffbf2e 0%, #ff6b4a 100%)',
  },
];

export const getBoardSkin = (id: BoardSkinId): BoardSkin =>
  BOARD_SKINS.find((s) => s.id === id) ?? BOARD_SKINS[0];

export const WAVE_SETS = [
  { set: 1, name: '에메랄드 라군', minDistance: 0, baseSpeed: 22, waveHeight: 5.8 },
  { set: 2, name: '터쿼이즈 배럴', minDistance: 220, baseSpeed: 27, waveHeight: 6.9 },
  { set: 3, name: '코랄 빅 스웰', minDistance: 520, baseSpeed: 31, waveHeight: 7.7 },
  { set: 4, name: '선라이트 파이프', minDistance: 900, baseSpeed: 35, waveHeight: 8.4 },
];

export const MAX_LIVES = 3;
export const BEST_SCORE_STORAGE_KEY = 'coral_break_best_score_v1';

// Wave geometry bounds (parametric u in [0, 1])
export const WAVE_Z_MIN = -95; // Far ahead down the line
export const WAVE_Z_MAX = 24;  // Behind the camera
export const WAVE_SEGMENTS_U = 52;
export const WAVE_SEGMENTS_Z = 84;
export const SURFER_U_MIN = 0.08;
export const SURFER_U_MAX = 0.68; // Upper face right below the curling lip

// Outer ocean mesh bounds (right edge stitches seamlessly to u = 0 at WAVE_SEAM_X)
export const WAVE_SEAM_X = -15.0;
export const OUTER_OCEAN_MIN_X = -240.0;
export const OUTER_OCEAN_Z_MIN = -220.0;
export const OUTER_OCEAN_Z_MAX = 40.0;
export const OUTER_OCEAN_SEGMENTS_X = 36;
export const OUTER_OCEAN_SEGMENTS_Z = 76;

// Back/right ocean mesh bounds (extends ocean surface behind & beyond the wave to the right horizon)
export const BACK_OCEAN_MAX_X = 240.0;
export const BACK_OCEAN_SEGMENTS_X = 36;
export const BACK_OCEAN_SEGMENTS_Z = 64;

// Periodic Big Swell event tuning (seconds)
export const BIG_SWELL_FIRST_DELAY = 18;
export const BIG_SWELL_INTERVAL_MIN = 28;
export const BIG_SWELL_INTERVAL_MAX = 38;
export const BIG_SWELL_WARN_DURATION = 3.5;
export const BIG_SWELL_ACTIVE_DURATION = 10.5;
export const BIG_SWELL_RECEDE_DURATION = 4.5;
export const BIG_SWELL_HEIGHT_BOOST = 0.24;
export const BIG_SWELL_SPEED_BOOST = 4.2;
