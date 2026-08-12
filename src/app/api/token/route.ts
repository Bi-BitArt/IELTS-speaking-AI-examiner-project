import { GoogleGenAI, Modality } from "@google/genai";
import { NextResponse } from "next/server";
import {
  DEFAULT_VOICE,
  LIVE_MODEL,
  PART1_SILENCE_MS,
} from "@/lib/config";
import { buildExaminerInstruction } from "@/lib/examiner-prompt";

export const runtime = "nodejs";

/**
 * ブラウザから Live API へ直接繋ぐための一時トークンを発行する。
 *
 * API キーをクライアントに出すわけにはいかないため、
 * サーバでトークンを作り、モデルを固定した上で渡す。
 *
 * 注意: 試験官プロンプトはクライアントに渡っているため、開発者ツールから読める。
 * プロンプト自体を秘匿する必要が出たら、WebSocket をサーバで中継する構成に変える。
 * プロトタイプ段階では許容している。
 */
export async function POST(req: Request) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "GEMINI_API_KEY が設定されていません。.env.local を確認してください。" },
      { status: 500 },
    );
  }

  let voice = DEFAULT_VOICE;
  let frames: string[] = ["Hometown", "Work or Study", "Free time"];
  try {
    const body = await req.json();
    if (typeof body?.voice === "string") voice = body.voice;
    if (Array.isArray(body?.frames) && body.frames.length) frames = body.frames;
  } catch {
    // ボディなしでも既定値で動かす
  }

  const ai = new GoogleGenAI({ apiKey });

  const liveConfig = {
    responseModalities: [Modality.AUDIO],
    systemInstruction: {
      parts: [{ text: buildExaminerInstruction(frames) }],
    },
    speechConfig: {
      voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
    },
    // 採点に必要なので双方の文字起こしを有効化する
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    realtimeInputConfig: {
      automaticActivityDetection: {
        silenceDurationMs: PART1_SILENCE_MS,
      },
    },
  };

  try {
    const token = await ai.authTokens.create({
      config: {
        uses: 1,
        expireTime: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        newSessionExpireTime: new Date(Date.now() + 2 * 60 * 1000).toISOString(),
        liveConnectConstraints: {
          model: LIVE_MODEL,
          config: liveConfig,
        },
        httpOptions: { apiVersion: "v1alpha" },
      },
    });

    return NextResponse.json({
      token: token.name,
      model: LIVE_MODEL,
      config: liveConfig,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: `トークンの発行に失敗しました: ${message}` },
      { status: 500 },
    );
  }
}
