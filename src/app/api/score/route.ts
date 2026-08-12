import { GoogleGenAI } from "@google/genai";
import { NextResponse } from "next/server";
import { SCORING_MODEL } from "@/lib/config";
import { computeSessionMetrics, type CandidateTurn } from "@/lib/metrics";
import {
  SCORING_SYSTEM_INSTRUCTION,
  TEXT_ONLY_ADDENDUM,
  buildScoringPrompt,
  buildTextOnlyPrompt,
  scoringResponseSchema,
  type ScoringResult,
} from "@/lib/scoring";

export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * セッション終了後の採点。
 *
 * リアルタイム会話とは意図的に分離している。
 * 会話中のモデルに採点までさせると応答性が落ちるうえ、
 * 本番でも受験中にスコアは告げられないため。
 */
export async function POST(req: Request) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "GEMINI_API_KEY が設定されていません。" },
      { status: 500 },
    );
  }

  let turns: CandidateTurn[];
  /** 音声なし。書き起こしのみで採点する（校正コーパス用・診断用） */
  let textOnly = false;
  try {
    const body = await req.json();
    turns = body.turns;
    textOnly = body.textOnly === true;
    if (!Array.isArray(turns) || turns.length === 0) {
      return NextResponse.json(
        { error: "採点対象の解答がありません。" },
        { status: 400 },
      );
    }
  } catch {
    return NextResponse.json(
      { error: "リクエストの形式が不正です。" },
      { status: 400 },
    );
  }

  // 数値はここで確定させ、モデルには推測させない（設計原則2）
  const metrics = computeSessionMetrics(turns);
  const transcript = turns.map((t) => ({
    turnIndex: t.index,
    question: t.question,
    answer: t.chunks.map((c) => c.text).join(""),
  }));

  const ai = new GoogleGenAI({ apiKey });

  try {
    const response = await ai.models.generateContent({
      model: SCORING_MODEL,
      contents: textOnly
        ? buildTextOnlyPrompt(transcript)
        : buildScoringPrompt(metrics, transcript),
      config: {
        systemInstruction: textOnly
          ? SCORING_SYSTEM_INSTRUCTION + TEXT_ONLY_ADDENDUM
          : SCORING_SYSTEM_INSTRUCTION,
        responseMimeType: "application/json",
        responseSchema: scoringResponseSchema,
        // 採点のばらつきを抑える
        temperature: 0.2,
      },
    });

    const text = response.text;
    if (!text) {
      return NextResponse.json(
        { error: "採点結果が空でした。" },
        { status: 502 },
      );
    }

    const result = JSON.parse(text) as ScoringResult;
    return NextResponse.json({ result, metrics });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: `採点に失敗しました: ${message}` },
      { status: 500 },
    );
  }
}
