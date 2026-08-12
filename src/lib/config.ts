export const LIVE_MODEL =
  process.env.GEMINI_LIVE_MODEL ?? "gemini-3.1-flash-live-preview";

/**
 * 採点モデル。
 *
 * 判断の質だけを見れば Pro のほうが望ましいが、Pro は無料枠が 0 のため使えない
 * （429 Quota exceeded, limit: 0）。課金を有効にしたら
 * GEMINI_SCORING_MODEL=gemini-3.1-pro-preview に切り替えて精度を比較する価値がある。
 */
export const SCORING_MODEL =
  process.env.GEMINI_SCORING_MODEL ?? "gemini-3.6-flash";

/**
 * Part 1 の VAD 設定。
 *
 * サーバ既定は約800ms だが、IELTS の解答には考えるための沈黙が普通に含まれる。
 * 800ms では "Well..." の途中で試験官が話し始めてしまうため緩めてある。
 * この値は実際に受けてみた体感で詰める前提の暫定値。
 */
export const PART1_SILENCE_MS = 1400;

/**
 * 試験官の声。どれが本番らしいかは耳で判断するしかないため UI から選べるようにしてある。
 */
export const EXAMINER_VOICES = [
  "Charon",
  "Kore",
  "Puck",
  "Aoede",
  "Fenrir",
  "Leda",
  "Orus",
  "Zephyr",
] as const;

export const DEFAULT_VOICE = "Charon";
