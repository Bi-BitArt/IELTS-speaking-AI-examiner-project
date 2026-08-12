/**
 * 設計原則2「測れるものは計算する」の実装。
 *
 * ここで計算した数値は確定値としてスコアリングプロンプトに渡す。
 * モデルに「流暢さはどうでしたか」と尋ねると印象論が返るが、
 * 「WPM 158、1秒超のポーズ 7回」という事実を渡せば印象論の余地が減る。
 */

/** マイク音声から算出した、発話/無音の区間 */
export interface SpeechSegment {
  startMs: number;
  endMs: number;
}

/** 発話中に挟まった無音 */
export interface Pause {
  startMs: number;
  durationMs: number;
  /** 直前に発話されていた語（ポーズ位置の手がかり） */
  precedingText?: string;
}

/** Live API の文字起こしチャンクと、その到着時刻 */
export interface TranscriptChunk {
  text: string;
  /** セッション開始からの経過ms。チャンク到着時刻なので概算アラインメント */
  atMs: number;
}

export interface CandidateTurn {
  index: number;
  /** 直前の試験官の質問 */
  question: string;
  chunks: TranscriptChunk[];
  startMs: number;
  endMs: number;
  segments: SpeechSegment[];
}

export interface TurnMetrics {
  index: number;
  question: string;
  text: string;
  wordCount: number;
  /** 質問終了から最初の発声までの時間。長ければ着想に詰まったサイン */
  responseLatencyMs: number;
  /** 総経過時間（ポーズ込み） */
  totalMs: number;
  /** 実際に声を出していた時間 */
  phonationMs: number;
  /** 発話速度: ポーズ込みの語/分 */
  speechRateWpm: number;
  /** 調音速度: ポーズを除いた語/分 */
  articulationRateWpm: number;
  /** 発話時間の割合。低いほど間が多い */
  phonationRatio: number;
  /** 250ms以上の無音 */
  pauses: Pause[];
  longPauseCount: number;
  /** 平均連続発話長（ポーズ間の語数）。SLA研究で標準的な流暢さ指標 */
  meanLengthOfRun: number;
  fillers: FillerHit[];
  repetitions: string[];
}

export interface FillerHit {
  token: string;
  count: number;
}

export interface SessionMetrics {
  turns: TurnMetrics[];
  overall: {
    totalWords: number;
    totalPhonationMs: number;
    totalElapsedMs: number;
    speechRateWpm: number;
    articulationRateWpm: number;
    phonationRatio: number;
    longPauseCount: number;
    fillerRatePer100Words: number;
    meanLengthOfRun: number;
  };
}

/** 明確なフィラー。"like" や "you know" は正当な用法があるため別扱い */
const CLEAR_FILLERS = ["um", "uhm", "erm", "uh", "er", "ah", "mm", "hmm"];
const HEDGE_FILLERS = ["you know", "i mean", "sort of", "kind of", "like"];

const PAUSE_THRESHOLD_MS = 250;
const LONG_PAUSE_THRESHOLD_MS = 1000;

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s-]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** フィラーを除いた実質的な語数。WPM を水増ししないため */
export function countContentWords(text: string): number {
  const tokens = tokenize(text);
  return tokens.filter((t) => !CLEAR_FILLERS.includes(t)).length;
}

export function detectFillers(text: string): FillerHit[] {
  const lower = text.toLowerCase();
  const tokens = tokenize(text);
  const hits: FillerHit[] = [];

  for (const f of CLEAR_FILLERS) {
    const count = tokens.filter((t) => t === f).length;
    if (count > 0) hits.push({ token: f, count });
  }
  for (const f of HEDGE_FILLERS) {
    const matches = lower.match(new RegExp(`\\b${f}\\b`, "g"));
    if (matches?.length) hits.push({ token: f, count: matches.length });
  }
  return hits.sort((a, b) => b.count - a.count);
}

/**
 * 直近語の反復と言い直しの検出。
 * "the the", "I I" のような即時反復を拾う簡易版。
 * 本格的な言い直し検出（"I went to— I visited"）は将来の課題。
 */
export function detectRepetitions(text: string): string[] {
  const tokens = tokenize(text);
  const found: string[] = [];
  for (let i = 1; i < tokens.length; i++) {
    if (tokens[i] === tokens[i - 1] && tokens[i].length > 0) {
      found.push(tokens[i]);
    }
  }
  return found;
}

/** 発話区間の隙間からポーズを抽出する */
export function extractPauses(
  segments: SpeechSegment[],
  chunks: TranscriptChunk[],
): Pause[] {
  const pauses: Pause[] = [];
  for (let i = 1; i < segments.length; i++) {
    const gapStart = segments[i - 1].endMs;
    const gapEnd = segments[i].startMs;
    const duration = gapEnd - gapStart;
    if (duration >= PAUSE_THRESHOLD_MS) {
      // ポーズ直前までに到着していた文字起こしの末尾を手がかりとして添える
      const before = chunks
        .filter((c) => c.atMs <= gapStart)
        .map((c) => c.text)
        .join("");
      const tail = before.trim().split(/\s+/).slice(-4).join(" ");
      pauses.push({
        startMs: gapStart,
        durationMs: duration,
        precedingText: tail || undefined,
      });
    }
  }
  return pauses;
}

export function computeTurnMetrics(turn: CandidateTurn): TurnMetrics {
  const text = turn.chunks.map((c) => c.text).join("").trim();
  const wordCount = countContentWords(text);
  const pauses = extractPauses(turn.segments, turn.chunks);

  const phonationMs = turn.segments.reduce(
    (sum, s) => sum + (s.endMs - s.startMs),
    0,
  );
  const totalMs = Math.max(turn.endMs - turn.startMs, 1);
  const firstVoice = turn.segments[0]?.startMs ?? turn.startMs;

  const speechRateWpm = (wordCount / totalMs) * 60000;
  const articulationRateWpm =
    phonationMs > 0 ? (wordCount / phonationMs) * 60000 : 0;

  // ポーズで区切られた「連続発話のかたまり」の数
  const runCount = pauses.length + 1;

  return {
    index: turn.index,
    question: turn.question,
    text,
    wordCount,
    responseLatencyMs: Math.max(firstVoice - turn.startMs, 0),
    totalMs,
    phonationMs,
    speechRateWpm: round(speechRateWpm),
    articulationRateWpm: round(articulationRateWpm),
    phonationRatio: round(phonationMs / totalMs, 3),
    pauses,
    longPauseCount: pauses.filter((p) => p.durationMs >= LONG_PAUSE_THRESHOLD_MS)
      .length,
    meanLengthOfRun: round(wordCount / runCount, 1),
    fillers: detectFillers(text),
    repetitions: detectRepetitions(text),
  };
}

export function computeSessionMetrics(turns: CandidateTurn[]): SessionMetrics {
  const turnMetrics = turns.map(computeTurnMetrics);

  const totalWords = turnMetrics.reduce((s, t) => s + t.wordCount, 0);
  const totalPhonationMs = turnMetrics.reduce((s, t) => s + t.phonationMs, 0);
  const totalElapsedMs = turnMetrics.reduce((s, t) => s + t.totalMs, 0);
  const totalFillers = turnMetrics.reduce(
    (s, t) => s + t.fillers.reduce((a, f) => a + f.count, 0),
    0,
  );
  const totalRuns = turnMetrics.reduce((s, t) => s + t.pauses.length + 1, 0);

  return {
    turns: turnMetrics,
    overall: {
      totalWords,
      totalPhonationMs,
      totalElapsedMs,
      speechRateWpm: round(
        totalElapsedMs > 0 ? (totalWords / totalElapsedMs) * 60000 : 0,
      ),
      articulationRateWpm: round(
        totalPhonationMs > 0 ? (totalWords / totalPhonationMs) * 60000 : 0,
      ),
      phonationRatio: round(
        totalElapsedMs > 0 ? totalPhonationMs / totalElapsedMs : 0,
        3,
      ),
      longPauseCount: turnMetrics.reduce((s, t) => s + t.longPauseCount, 0),
      fillerRatePer100Words: round(
        totalWords > 0 ? (totalFillers / totalWords) * 100 : 0,
        1,
      ),
      meanLengthOfRun: round(totalRuns > 0 ? totalWords / totalRuns : 0, 1),
    },
  };
}

function round(n: number, digits = 0): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}
