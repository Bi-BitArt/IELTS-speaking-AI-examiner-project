import { GoogleGenAI, type Session } from "@google/genai";
import type { CandidateTurn, SpeechSegment, TranscriptChunk } from "./metrics";

const INPUT_SAMPLE_RATE = 16000;
const OUTPUT_SAMPLE_RATE = 24000;

/** RMS がこれを超えたら発声とみなす。環境ノイズに応じて要調整 */
const SPEECH_ON_THRESHOLD = 0.012;
/** ヒステリシス。閾値付近でのばたつきを防ぐ */
const SPEECH_OFF_THRESHOLD = 0.006;

export type SessionState =
  | "idle"
  | "connecting"
  | "listening"
  | "examiner_speaking"
  | "finished"
  | "error";

export interface ExamSessionCallbacks {
  onStateChange: (state: SessionState) => void;
  onExaminerText: (fullText: string) => void;
  onCandidateText: (fullText: string) => void;
  onTurnComplete: (turns: CandidateTurn[]) => void;
  onError: (message: string) => void;
  onFinished: (turns: CandidateTurn[]) => void;
}

export class ExamSession {
  private session: Session | null = null;
  private inputCtx: AudioContext | null = null;
  private outputCtx: AudioContext | null = null;
  private recorderNode: AudioWorkletNode | null = null;
  private playerNode: AudioWorkletNode | null = null;
  private micStream: MediaStream | null = null;

  private startedAt = 0;
  private elapsedMs = 0;

  /** 発話/無音のタイムライン構築用 */
  private inSpeech = false;
  private segmentStart = 0;
  private segments: SpeechSegment[] = [];

  private currentQuestion = "";
  private currentAnswerChunks: TranscriptChunk[] = [];
  private answerStartMs = 0;
  private examinerWasSpeaking = false;

  private turns: CandidateTurn[] = [];
  private allExaminerText = "";
  private allCandidateText = "";
  private finished = false;

  constructor(private callbacks: ExamSessionCallbacks) {}

  async start(voice: string, frames: string[]): Promise<void> {
    this.callbacks.onStateChange("connecting");

    try {
      const res = await fetch("/api/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ voice, frames }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "トークン取得に失敗しました");

      await this.setupAudio();

      const ai = new GoogleGenAI({ apiKey: data.token });
      this.startedAt = performance.now();

      this.session = await ai.live.connect({
        model: data.model,
        config: data.config,
        callbacks: {
          onopen: () => {
            this.callbacks.onStateChange("listening");
            // 試験官から話し始めてもらう
            this.session?.sendRealtimeInput({
              text: "The candidate has entered the room and is seated. Begin the test now.",
            });
          },
          onmessage: (msg: unknown) => this.handleMessage(msg),
          onerror: (e: ErrorEvent) => {
            this.callbacks.onError(e.message || "接続エラーが発生しました");
            this.callbacks.onStateChange("error");
          },
          onclose: () => {
            if (!this.finished) this.finalize();
          },
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.callbacks.onError(message);
      this.callbacks.onStateChange("error");
      await this.cleanup();
    }
  }

  private async setupAudio(): Promise<void> {
    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    this.inputCtx = new AudioContext({ sampleRate: INPUT_SAMPLE_RATE });
    await this.inputCtx.audioWorklet.addModule("/pcm-recorder.js");

    const source = this.inputCtx.createMediaStreamSource(this.micStream);
    this.recorderNode = new AudioWorkletNode(this.inputCtx, "pcm-recorder");
    this.recorderNode.port.onmessage = (event) => this.handleMicChunk(event.data);
    source.connect(this.recorderNode);

    this.outputCtx = new AudioContext({ sampleRate: OUTPUT_SAMPLE_RATE });
    await this.outputCtx.audioWorklet.addModule("/pcm-player.js");
    this.playerNode = new AudioWorkletNode(this.outputCtx, "pcm-player");
    this.playerNode.connect(this.outputCtx.destination);
  }

  private handleMicChunk(data: {
    pcm: ArrayBuffer;
    rms: number[];
    frameMs: number;
  }): void {
    this.trackSpeechTimeline(data.rms, data.frameMs);

    if (!this.session) return;
    this.session.sendRealtimeInput({
      audio: {
        data: arrayBufferToBase64(data.pcm),
        mimeType: `audio/pcm;rate=${INPUT_SAMPLE_RATE}`,
      },
    });
  }

  /**
   * RMS の列から発話区間を組み立てる。
   * ここで得た区間の「隙間」が、後の採点でポーズとして分類される。
   */
  private trackSpeechTimeline(rmsFrames: number[], frameMs: number): void {
    for (const rms of rmsFrames) {
      this.elapsedMs += frameMs;

      if (!this.inSpeech && rms > SPEECH_ON_THRESHOLD) {
        this.inSpeech = true;
        this.segmentStart = this.elapsedMs;
      } else if (this.inSpeech && rms < SPEECH_OFF_THRESHOLD) {
        this.inSpeech = false;
        if (this.elapsedMs - this.segmentStart > 40) {
          this.segments.push({
            startMs: this.segmentStart,
            endMs: this.elapsedMs,
          });
        }
      }
    }
  }

  private handleMessage(msg: unknown): void {
    const m = msg as {
      serverContent?: {
        modelTurn?: { parts?: { inlineData?: { data?: string } }[] };
        inputTranscription?: { text?: string };
        outputTranscription?: { text?: string };
        interrupted?: boolean;
        turnComplete?: boolean;
      };
    };
    const content = m.serverContent;
    if (!content) return;

    if (content.interrupted) {
      this.playerNode?.port.postMessage({ type: "clear" });
    }

    // 試験官の音声
    for (const part of content.modelTurn?.parts ?? []) {
      const b64 = part.inlineData?.data;
      if (b64) {
        this.playerNode?.port.postMessage({ pcm: base64ToArrayBuffer(b64) });
      }
    }

    // 試験官の発話（文字起こし）
    if (content.outputTranscription?.text) {
      // 受験者が答え終わり、試験官が次の質問を始めた合図
      if (!this.examinerWasSpeaking && this.currentAnswerChunks.length > 0) {
        this.closeTurn();
      }
      this.examinerWasSpeaking = true;
      this.callbacks.onStateChange("examiner_speaking");

      this.currentQuestion += content.outputTranscription.text;
      this.allExaminerText += content.outputTranscription.text;
      this.callbacks.onExaminerText(this.allExaminerText);

      if (this.allExaminerText.includes("end of Part One")) {
        setTimeout(() => this.finalize(), 3000);
      }
    }

    // 受験者の発話（文字起こし）
    if (content.inputTranscription?.text) {
      if (this.examinerWasSpeaking) {
        this.examinerWasSpeaking = false;
        this.answerStartMs = this.elapsedMs;
        this.callbacks.onStateChange("listening");
      }
      if (this.currentAnswerChunks.length === 0) {
        this.answerStartMs = this.elapsedMs;
      }

      this.currentAnswerChunks.push({
        text: content.inputTranscription.text,
        atMs: this.elapsedMs,
      });
      this.allCandidateText += content.inputTranscription.text;
      this.callbacks.onCandidateText(this.allCandidateText);
    }

    if (content.turnComplete) {
      this.callbacks.onStateChange("listening");
    }
  }

  private closeTurn(): void {
    if (this.currentAnswerChunks.length === 0) return;

    const startMs = this.answerStartMs;
    const endMs = this.elapsedMs;

    this.turns.push({
      index: this.turns.length + 1,
      question: this.currentQuestion.trim(),
      chunks: [...this.currentAnswerChunks],
      startMs,
      endMs,
      segments: this.segments.filter(
        (s) => s.startMs >= startMs && s.endMs <= endMs,
      ),
    });

    this.currentQuestion = "";
    this.currentAnswerChunks = [];
    this.callbacks.onTurnComplete([...this.turns]);
  }

  private finalize(): void {
    if (this.finished) return;
    this.finished = true;
    this.closeTurn();
    this.callbacks.onStateChange("finished");
    this.callbacks.onFinished([...this.turns]);
    void this.cleanup();
  }

  async stop(): Promise<void> {
    this.finalize();
  }

  private async cleanup(): Promise<void> {
    try {
      this.session?.close();
    } catch {
      // 既に閉じている場合は無視
    }
    this.session = null;
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.micStream = null;
    await this.inputCtx?.close().catch(() => {});
    await this.outputCtx?.close().catch(() => {});
    this.inputCtx = null;
    this.outputCtx = null;
  }
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}
