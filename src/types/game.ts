export type GamePhase = 'title' | 'playing' | 'practice' | 'paused' | 'gameover';

export type BoardSkinId = 'coral' | 'mint' | 'lagoon' | 'sunburst';

export type CameraMode = 'dynamic' | 'barrel' | 'classic';

export interface BoardSkin {
  id: BoardSkinId;
  name: string;
  deckPrimary: string;
  deckSecondary: string;
  stripeColor: string;
  finColor: string;
  swatch: string;
}

export interface TrickToast {
  id: number;
  label: string;
  points: number;
}

export type AiSkill = 'pro' | 'mid' | 'low';

export interface RacerSummary {
  id: number;
  label: string;
  isHuman: boolean;
  isLocal: boolean;
  aiSkill?: AiSkill;
  score: number;
  distance: number;
  lives: number;
  retired: boolean;
  rank: number;
  color: string;
}

export interface GameHudState {
  phase: GamePhase;
  score: number;
  bestScore: number;
  distance: number;
  speedKph: number;
  combo: number;
  lives: number;
  maxLives: number;
  waveSet: number;
  setName: string;
  inBarrel: boolean;
  barrelProgress: number; // 0..1 when riding through a barrel
  barrelSubPhase: 'none' | 'forming' | 'open' | 'pinching' | 'reopening' | 'collapsing';
  barrelHoldSeconds: number;
  barrelCount: number;
  bestAirCombo: number;
  shellsCollected: number;
  isAirborne: boolean;
  wipeoutFlash: boolean;
  dropletPulse: boolean;
  highSpeed: boolean;
  trickToast: TrickToast | null;
  cameraMode: CameraMode;
  muted: boolean;
  boardSkin: BoardSkinId;
  isNewBest: boolean;
  swellPhase: 'calm' | 'incoming' | 'active' | 'receding';
  swellBoost: number; // 0..1 active big swell intensity
  waveSection:
    | 'forming'
    | 'shoulder'
    | 'jacking'
    | 'peeling'
    | 'barrel'
    | 'closeout'
    | 'dissipating';
  inWhitewater: boolean;
  waveCatchPressure: number; // 0..1 big wave overtaking a slow/stalled surfer
  waveFadeAmount: number;    // 0..1 gentle wave subsiding beneath a slow surfer
  totalRacers: number;
  myRank: number;
  standings: RacerSummary[];
}
