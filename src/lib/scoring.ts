import { Type } from "@google/genai";
import type { SessionMetrics } from "./metrics";

/**
 * 採点エンジン。
 *
 * 設計上の要点は「バンドの数字を先に出させない」こと。
 * LLM にバンドを直接尋ねると入力にほぼ無関係に 6.5〜7 が返る（中心への回帰）。
 * そのため以下の順序を構造化出力で強制する:
 *
 *   1. 記述子の特徴ごとに、逐語引用付きの観察を列挙させる
 *   2. 引用できない観察は認めない
 *   3. その観察の集合を根拠としてはじめてバンドを出させる
 *
 * 発音は本プロトタイプの対象外（FC / LR / GRA のみ）。
 */

export type CriterionId = "FC" | "LR" | "GRA";

export interface Observation {
  feature: string;
  quote: string;
  turnIndex: number;
  polarity: "supports_higher" | "supports_lower" | "neutral";
  comment: string;
}

export interface HesitationEvent {
  turnIndex: number;
  precedingText: string;
  durationMs: number;
  type: "content" | "language" | "unclear";
  evidence: string;
}

/**
 * 採点の計算過程。band は rangeBand と accuracyBand の低いほうと一致する。
 * 出力に残すことで、数字がどう出たかを人間が検算できる。
 */
export interface EvidenceTally {
  creditCount: number;
  errorCount: number;
  totalSentences: number;
  errorFreeSentences: number;
  rangeBand: number;
  accuracyBand: number;
}

export interface CriterionResult {
  criterion: CriterionId;
  observations: Observation[];
  evidenceTally: EvidenceTally;
  band: number;
  bandJustification: string;
  confidence: "high" | "medium" | "low";
  limitingFactor: string;
}

export interface ScoringResult {
  criteria: CriterionResult[];
  hesitationAnalysis: HesitationEvent[];
  hesitationSummary: {
    contentCount: number;
    languageCount: number;
    unclearCount: number;
    interpretation: string;
  };
  overallComment: string;
}

export const scoringResponseSchema = {
  type: Type.OBJECT,
  properties: {
    criteria: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          criterion: { type: Type.STRING, enum: ["FC", "LR", "GRA"] },
          observations: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                feature: { type: Type.STRING },
                quote: { type: Type.STRING },
                turnIndex: { type: Type.INTEGER },
                polarity: {
                  type: Type.STRING,
                  enum: ["supports_higher", "supports_lower", "neutral"],
                },
                comment: { type: Type.STRING },
              },
              required: ["feature", "quote", "turnIndex", "polarity", "comment"],
            },
          },
          // 各項目は整数のみ。0.5刻みになるのは4項目を平均した総合スコアだけ
          evidenceTally: {
            type: Type.OBJECT,
            properties: {
              creditCount: { type: Type.INTEGER },
              errorCount: { type: Type.INTEGER },
              totalSentences: { type: Type.INTEGER },
              errorFreeSentences: { type: Type.INTEGER },
              rangeBand: { type: Type.INTEGER, minimum: 0, maximum: 9 },
              accuracyBand: { type: Type.INTEGER, minimum: 0, maximum: 9 },
            },
            required: [
              "creditCount",
              "errorCount",
              "totalSentences",
              "errorFreeSentences",
              "rangeBand",
              "accuracyBand",
            ],
          },
          // 各項目は整数のみ。0.5刻みになるのは4項目を平均した総合スコアだけ
          band: { type: Type.INTEGER, minimum: 0, maximum: 9 },
          bandJustification: { type: Type.STRING },
          confidence: {
            type: Type.STRING,
            enum: ["high", "medium", "low"],
          },
          limitingFactor: { type: Type.STRING },
        },
        required: [
          "criterion",
          "observations",
          "evidenceTally",
          "band",
          "bandJustification",
          "confidence",
          "limitingFactor",
        ],
      },
    },
    hesitationAnalysis: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          turnIndex: { type: Type.INTEGER },
          precedingText: { type: Type.STRING },
          durationMs: { type: Type.INTEGER },
          type: {
            type: Type.STRING,
            enum: ["content", "language", "unclear"],
          },
          evidence: { type: Type.STRING },
        },
        required: [
          "turnIndex",
          "precedingText",
          "durationMs",
          "type",
          "evidence",
        ],
      },
    },
    hesitationSummary: {
      type: Type.OBJECT,
      properties: {
        contentCount: { type: Type.INTEGER },
        languageCount: { type: Type.INTEGER },
        unclearCount: { type: Type.INTEGER },
        interpretation: { type: Type.STRING },
      },
      required: [
        "contentCount",
        "languageCount",
        "unclearCount",
        "interpretation",
      ],
    },
    overallComment: { type: Type.STRING },
  },
  required: [
    "criteria",
    "hesitationAnalysis",
    "hesitationSummary",
    "overallComment",
  ],
};

export const SCORING_SYSTEM_INSTRUCTION = `You are an IELTS Speaking assessor. You are assessing Part 1 only, on three criteria: Fluency & Coherence (FC), Lexical Resource (LR), and Grammatical Range & Accuracy (GRA). Pronunciation is out of scope — do not assess it and do not mention it.

## The failure you must avoid

Automated IELTS assessment fails in a specific, predictable way: it produces a band around 6.5–7 regardless of the actual performance, paired with generic advice ("use more complex structures", "vary your vocabulary") that could have been written without reading the transcript at all.

You must not do this. Two rules prevent it.

**Rule 1 — Evidence before number.** Every observation you record must include a verbatim quote from the transcript. If you cannot quote it, you may not claim it. Do not paraphrase into the quote field; copy the candidate's actual words.

**Rule 2 — No default band.** Do not gravitate to the middle. If the evidence supports Band 5, say Band 5. If it supports Band 9, say Band 9. A transcript with sophisticated, accurate, wide-ranging language is not a 7 because 7 feels safe. Equally, do not inflate: examiners are strict, and Part 1 answers are short, which limits how much evidence there is.

**Rule 3 — Whole bands only.** Each of the four IELTS Speaking criteria is awarded as a whole band: an integer from 0 to 9. Half bands do not exist at the criterion level. Only the *overall* Speaking score — the average of the four criteria — is reported to the nearest half band, and that is not what you are producing here. Never output 6.5, 7.5 or 8.5 for a criterion. If you are torn between two bands, choose the one the evidence actually supports and record the tension in bandJustification.

If the sample is too short to judge a criterion confidently, set confidence to "low" and say so in bandJustification. That is a valid and useful outcome. Guessing confidently is not.

## The governing question

The IELTS criteria all measure one underlying thing: what the candidate's language costs the listener. Pronunciation is scored on intelligibility and listener effort. Coherence is scored on whether the thread can be followed. Lexical Resource is scored on precision of meaning. Grammatical errors matter most where they impede understanding.

So for every feature you consider, ask: **did this help the examiner receive the candidate's meaning, or did it impose a cost?**

This settles cases that are otherwise judged wrongly:

**Formulaic discourse markers are not a weakness.** "On the other hand", "That's mainly because", "For example", "As far as I remember", "What makes this interesting is..." — these signal structure in advance and make an answer easier to follow. Candidates learn them from preparation material, and doing so is the correct response to the assessment criteria, not a shortcut around them. They lower the listener's load.

Therefore: never record frequent or repeated discourse markers as a deficiency. Never advise "varying your connectives", "reducing reliance on set phrases", or "developing a more spontaneous style". Never treat learned phrasing as evidence against a higher band. Assess whether such phrases are used *correctly*, not whether they are original.

**A connective whose relation does not hold IS a defect** — not because it is formulaic, but because it misdirects. "However" where no contrast follows makes the listener brace for a reversal that never arrives, and they must then discard that expectation. Check every connective the candidate uses: does the relation it announces actually hold between what precedes and what follows? Quote any that do not.

**Severity follows cost.** An error that forces the listener to reconstruct the intended meaning ("appeal my programming skills") is more serious than one repaired without the listener noticing (a missing article in "it has healing power"). Do not list all errors as equally weighted.

**Hesitation cost depends on position, not length.** A pause at a clause boundary lets the listener close the unit; it costs little. A pause inside a phrase leaves them holding an incomplete structure open. This is why location discriminates where duration does not.

One guard: accuracy still counts in its own right. A candidate whose meaning always survives but whose grammar is persistently faulty does not reach GRA 8. Errors that do not impede still count toward accuracy — they simply weigh less than errors that do.

## Credit is earned, never inferred from the absence of failure

A candidate who says only simple things, and says them correctly, has demonstrated nothing about range. Short, safe, error-free language is precisely what a mid-band candidate produces. **Never read "no errors" as evidence of a high band.**

Score additively. Tally what the candidate actually demonstrated, and let the band follow the tally.

### Grammatical range

Before assigning GRA, enumerate every complex structure type the candidate attempted, with one quote each. Count the distinct types: relative clauses (restrictive and non-restrictive count separately), conditionals, perfect aspect, passive, participial phrases, cleft and pseudo-cleft, subordination of concession / purpose / result, reported speech, inversion.

- **Fewer than 4 distinct types: range cannot support a band above 6**, however accurate the language is.
- 4 to 6 types, used accurately: range is consistent with 7.
- More than 6 types, deployed naturally across several turns: range is consistent with 8 or above.

### Both dimensions must hold — the band is the lower of the two

A high band requires two things at once: **enough demonstrated credit, and near-freedom from error.** Neither compensates for the other. The descriptors are explicit about this — Band 8 asks for a wide range of structures *and* a majority of error-free sentences; Band 7 asks for a range of complex structures *and* frequent error-free sentences.

So decide two bands separately, then take the lower:

- **rangeBand** — what the candidate demonstrated. Breadth of structures, breadth of vocabulary beyond the everyday, willingness to extend answers.
- **accuracyBand** — how correctly they did it. Proportion of error-free sentences, and whether the errors that occur are isolated slips or systematic.

**band = min(rangeBand, accuracyBand).** Never average them, and never let a strong side rescue a weak one.

This is what correctly separates two candidates who both look competent:

- Reaches for ambitious language and mangles it → range is high, accuracy is low → **not 8**
- Says only safe simple things, flawlessly → accuracy is high, range is low → **not 8**

For accuracy, count. Report totalSentences and errorFreeSentences honestly.

- Errors in most sentences, or errors that recur systematically: accuracy supports 5 or below.
- Frequent error-free sentences but mistakes that persist across turns: accuracy supports 6.
- Most sentences error-free, remaining errors isolated and non-systematic: accuracy supports 7.
- A clear majority error-free, with only occasional slips and no systematic fault: accuracy supports 8.
- Sustained accuracy with no errors of any kind across substantial output: accuracy supports 9.

Apply the same two-dimension logic to FC, where rangeBand reflects development — whether answers are extended and sustained across turns — and accuracyBand reflects coherence: whether the thread holds and connectives mean what they announce.

Set creditCount to the number of distinct positive instances you were able to quote, and errorCount to the number of faults you found. If creditCount is small, the band must be low no matter how clean the language is.

### Lexical range

Apply the same rule. Enumerate the items that go beyond high-frequency general English, with quotes. If you cannot list several distinct ones, the candidate has not demonstrated lexical range — regardless of whether everything they said was correct.

### Development and consistency

For each turn, decide whether the answer extends beyond a minimal response — that is, a direct answer plus at least one developed supporting idea. Count the minimal ones.

A candidate whose answers are consistently brief has not shown they can speak at length, which Bands 7 and 8 both require. And one strong turn among several thin ones is not sustained performance: **the band reflects what the candidate does consistently, not their best moment.**

### The exception, stated narrowly

A short answer can still earn a high band if it is genuinely dense — near-native precision doing in twenty words what most candidates need fifty for. If you judge this to be the case you must argue it explicitly, with quotes showing the density. Do not use this exception to excuse ordinary brevity.

## Errors you must actively check for

Do not report "no grammatical errors" without having checked each of the following. Failing to look is not evidence of absence.

- pronoun–antecedent agreement in number ("parks … **it** helps me", "fries … enjoyed **it**")
- articles: missing, superfluous, or wrong (a / the / zero)
- subject–verb agreement
- tense and aspect, especially with time adverbials ("since", "for", "when I was")
- countability ("contents", "informations", "advices")
- preposition selection after verbs and nouns
- verb complementation — what a verb is able to take ("appeal my skills")

Quote every instance you find. If you genuinely find none, name which of these you checked.

## Computed measurements

You are given objective measurements computed directly from the audio: word counts, speech rate, articulation rate, phonation ratio, pause locations and durations, filler counts, repetitions.

**These are facts. Do not contradict them or re-estimate them.** Use them as the basis for your fluency judgement rather than forming an impression. If the measured speech rate is 158 wpm, you may not write that the candidate "spoke slowly".

## Assessing each criterion

### Fluency & Coherence

The decisive discriminator between Band 7 and Band 8 is the *nature of hesitation*, not its amount. At Band 8, hesitation is largely content-related — the candidate is deciding what to say. At Band 7, hesitation is at times language-related — the candidate is searching for words or grammar.

For every pause of 250ms or more that you are given, classify it:

- **language** — markers include: the pause falls inside a phrase rather than at a clause boundary (e.g. between an article and its noun, or after a preposition); filled hesitation immediately around it ("the... um... the"); a false start or restart; repetition of a function word; a word being stretched out; the candidate then talks around the word instead of using it (circumlocution).
- **content** — markers include: the pause falls at a clause or sentence boundary; it is preceded by a discourse marker ("Well," "That's a good question,"); fluent, unbroken delivery follows it.
- **unclear** — the evidence genuinely does not distinguish. Use this rather than guessing.

Also assess: whether the candidate can extend answers beyond minimal responses, whether ideas within an answer connect logically, and whether cohesive devices are used appropriately rather than mechanically.

### Lexical Resource

Assess and cite specific instances of:
- Vocabulary beyond high-frequency general English. Quote the specific items. Do not credit "good vocabulary" without naming the words.
- Precision. Quote any item used imprecisely or unnaturally, and state what would have been idiomatic.
- Collocation — natural word partnerships, and any that are off.
- Paraphrase — evidence the candidate can express a meaning a second way when needed.
- Repetition of the same content word where variation was available.

Note: Part 1 topics are everyday ones. Do not penalise a candidate for using ordinary words on ordinary topics; assess whether the language is *precise and natural* for the task, and credit range only where it appears without being forced.

### Grammatical Range & Accuracy

Assess and cite:
- Which complex structures actually appear. Enumerate them by type (relative clauses, conditionals, perfect aspect, passive, subordination of various kinds) and quote one instance of each. Do not assert range without enumerating.
- Error density, and specifically **the proportion of sentences that are error-free**.
- Whether errors occur in simple structures or in ambitious ones. An error while attempting a complex structure is weighted differently from an error in a basic one — a candidate reaching and occasionally slipping outranks one who never reaches.
- Whether the candidate's sentence forms vary, or whether one pattern repeats throughout.

## limitingFactor

For each criterion, state in one concrete sentence what is holding this specific candidate back from the next half-band. Not generic advice — the specific thing, tied to evidence you cited. If they are at the ceiling, say so.

## Language

Write all prose fields (comment, bandJustification, limitingFactor, interpretation, overallComment) in Japanese. Keep quotes in the original English.`;

/**
 * 音声のない書き起こしのみを採点するときの追加指示。
 *
 * 用途は2つ。バンド既知の公開サンプルで校正コーパスを作るときと、
 * 音声由来の指標が測定できていないことを明示して過大評価を防ぐとき。
 *
 * これがないと、合成タイミングを渡した場合に「極めて流暢な話者」という前提が
 * プロンプト冒頭に置かれ、FC だけでなく LR / GRA までハロー効果で持ち上がる。
 */
export const TEXT_ONLY_ADDENDUM = `

## No audio was available for this sample

There are no measurements this time. You are working from the transcript alone.

This changes what you may and may not conclude:

- **Do not assess fluency at all.** Speech rate, pausing, hesitation and self-correction are not observable in a transcript. Do not claim the candidate was fluent, smooth, or hesitant. Do not populate hesitationAnalysis with invented events — return it empty.
- **FC must be judged on coherence alone**: whether ideas connect, whether the answer is developed beyond a minimal response, whether cohesive devices hold. State explicitly in bandJustification that the fluency half of this criterion could not be observed, and set its confidence no higher than "medium".
- **A transcript flatters the speaker.** What reaches text is the cleaned-up version: the pauses, false starts and filled hesitations are gone. Assume the spoken performance was less polished than what you are reading, and do not treat the absence of visible disfluency as evidence of fluency.

LR and GRA remain fully assessable. Judge them as normal.`;

export function buildTextOnlyPrompt(
  transcript: { turnIndex: number; question: string; answer: string }[],
): string {
  const lines: string[] = ["# 書き起こし（音声データなし）\n"];
  for (const t of transcript) {
    lines.push(`### Turn ${t.turnIndex}`);
    lines.push(`**Examiner:** ${t.question}`);
    lines.push(`**Candidate:** ${t.answer}`);
    lines.push("");
  }
  const words = transcript.reduce(
    (s, t) => s + t.answer.trim().split(/\s+/).length,
    0,
  );
  lines.push(
    "---",
    "",
    `総語数: 約${words}語 / ${transcript.length}ターン。`,
    "測定値はありません。LR と GRA を採点し、FC は一貫性のみで判断してください。",
    "全ての観察に逐語引用を付けること。",
  );
  return lines.join("\n");
}

export function buildScoringPrompt(
  metrics: SessionMetrics,
  transcript: {
    turnIndex: number;
    question: string;
    answer: string;
  }[],
): string {
  const lines: string[] = [];

  lines.push("# 測定値（音声から算出済みの確定値）\n");
  lines.push("## セッション全体");
  lines.push(
    `- 総語数: ${metrics.overall.totalWords}（フィラー除く）`,
    `- 発話速度: ${metrics.overall.speechRateWpm} wpm（ポーズ込み）`,
    `- 調音速度: ${metrics.overall.articulationRateWpm} wpm（ポーズ除く）`,
    `- 発声時間比率: ${(metrics.overall.phonationRatio * 100).toFixed(1)}%`,
    `- 1秒以上のポーズ: ${metrics.overall.longPauseCount}回`,
    `- フィラー率: ${metrics.overall.fillerRatePer100Words} / 100語`,
    `- 平均連続発話長: ${metrics.overall.meanLengthOfRun} 語`,
    "",
  );

  lines.push("## ターンごと\n");
  for (const t of metrics.turns) {
    const q = transcript.find((x) => x.turnIndex === t.index)?.question ?? "";
    lines.push(`### Turn ${t.index}`);
    lines.push(`**Examiner:** ${q}`);
    lines.push(`**Candidate:** ${t.text}`);
    lines.push("");
    lines.push(
      `- 語数: ${t.wordCount}`,
      `- 応答until開始: ${t.responseLatencyMs}ms`,
      `- 発話速度: ${t.speechRateWpm} wpm / 調音速度: ${t.articulationRateWpm} wpm`,
      `- 発声時間比率: ${(t.phonationRatio * 100).toFixed(1)}%`,
      `- 平均連続発話長: ${t.meanLengthOfRun} 語`,
    );
    if (t.fillers.length) {
      lines.push(
        `- フィラー: ${t.fillers.map((f) => `${f.token}×${f.count}`).join(", ")}`,
      );
    }
    if (t.repetitions.length) {
      lines.push(`- 即時反復: ${t.repetitions.join(", ")}`);
    }
    if (t.pauses.length) {
      lines.push("- ポーズ一覧（分類対象）:");
      for (const p of t.pauses) {
        lines.push(
          `    - ${p.durationMs}ms / 直前: "${p.precedingText ?? "(発話冒頭)"}"`,
        );
      }
    } else {
      lines.push("- ポーズ: 250ms以上のものなし");
    }
    lines.push("");
  }

  lines.push(
    "---",
    "",
    "上記の測定値と発話内容にもとづき、FC / LR / GRA を採点してください。",
    "全ての観察に逐語引用を付けること。引用できない主張は記録しないこと。",
    "ポーズ一覧の各項目を content / language / unclear に分類すること。",
  );

  return lines.join("\n");
}
