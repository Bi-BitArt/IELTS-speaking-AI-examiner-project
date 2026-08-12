"use client";

import { useCallback, useRef, useState } from "react";
import { ExamSession, type SessionState } from "@/lib/live-session";
import { EXAMINER_VOICES, DEFAULT_VOICE } from "@/lib/config";
import { PART1_TOPIC_FRAMES } from "@/lib/examiner-prompt";
import type { CandidateTurn } from "@/lib/metrics";
import ScoreReport, { type ScoreResponse } from "./ScoreReport";

const STATUS_LABEL: Record<SessionState, string> = {
  idle: "",
  connecting: "接続中",
  listening: "録音中",
  examiner_speaking: "試験官が話しています",
  finished: "終了",
  error: "エラー",
};

export default function ExamRoom() {
  const [state, setState] = useState<SessionState>("idle");
  const [voice, setVoice] = useState<string>(DEFAULT_VOICE);
  const [frames, setFrames] = useState<string[]>([
    "Hometown",
    "Work or Study",
    "Free time",
  ]);
  const [showDebug, setShowDebug] = useState(false);
  const [examinerText, setExaminerText] = useState("");
  const [candidateText, setCandidateText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [scoring, setScoring] = useState(false);
  const [score, setScore] = useState<ScoreResponse | null>(null);

  const sessionRef = useRef<ExamSession | null>(null);

  const runScoring = useCallback(async (turns: CandidateTurn[]) => {
    if (turns.length === 0) {
      setError("解答が記録されませんでした。マイクの入力を確認してください。");
      return;
    }
    setScoring(true);
    try {
      const res = await fetch("/api/score", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ turns }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "採点に失敗しました");
      setScore(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScoring(false);
    }
  }, []);

  const start = useCallback(async () => {
    setError(null);
    setScore(null);
    setExaminerText("");
    setCandidateText("");

    const session = new ExamSession({
      onStateChange: setState,
      onExaminerText: setExaminerText,
      onCandidateText: setCandidateText,
      onTurnComplete: () => {},
      onError: setError,
      onFinished: (turns) => void runScoring(turns),
    });
    sessionRef.current = session;
    await session.start(voice, frames);
  }, [voice, frames, runScoring]);

  const stop = useCallback(async () => {
    await sessionRef.current?.stop();
  }, []);

  const toggleFrame = (label: string) => {
    setFrames((prev) =>
      prev.includes(label)
        ? prev.filter((f) => f !== label)
        : [...prev, label],
    );
  };

  const inExam =
    state === "connecting" ||
    state === "listening" ||
    state === "examiner_speaking";

  if (inExam) {
    return (
      <div className="exam-room">
        <div className="exam-status">{STATUS_LABEL[state]}</div>

        <div className="mic-orb" data-active={state === "listening"}>
          <div className="mic-dot" />
        </div>

        <button className="ghost" onClick={stop}>
          試験を終了する
        </button>

        {showDebug && (
          <div className="debug-panel">
            <div>
              <strong>Examiner:</strong> {examinerText || "—"}
            </div>
            <div style={{ marginTop: "0.5rem" }}>
              <strong>You:</strong> {candidateText || "—"}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      {state === "idle" && (
        <div className="setup">
          <div className="field">
            <label htmlFor="voice">試験官の声</label>
            <select
              id="voice"
              value={voice}
              onChange={(e) => setVoice(e.target.value)}
            >
              {EXAMINER_VOICES.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label>出題する話題（Part 1 の frame）</label>
            <div className="frames">
              {PART1_TOPIC_FRAMES.map((f) => (
                <button
                  key={f.id}
                  className="chip"
                  data-on={frames.includes(f.label)}
                  onClick={() => toggleFrame(f.label)}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <label>開発用</label>
            <button
              className="chip"
              data-on={showDebug}
              aria-pressed={showDebug}
              onClick={() => setShowDebug((v) => !v)}
            >
              試験中に文字起こしを表示
            </button>
          </div>

          <button
            className="primary"
            onClick={start}
            disabled={frames.length === 0}
          >
            試験を開始する
          </button>
        </div>
      )}

      {error && (
        <div className="error" style={{ marginTop: "1.5rem" }}>
          {error}
        </div>
      )}

      {scoring && (
        <p style={{ marginTop: "2rem" }} className="subtitle">
          採点中です。録音全体を分析しています…
        </p>
      )}

      {score && <ScoreReport data={score} transcript={candidateText} />}

      {state === "finished" && !scoring && (
        <button
          className="primary"
          style={{ marginTop: "2rem" }}
          onClick={() => {
            setState("idle");
            setScore(null);
          }}
        >
          もう一度受ける
        </button>
      )}

      {state === "idle" && (
        <p className="notice">
          試験中はフィードバックが一切出ません。本物の試験官が受験者に手応えを与えないよう訓練されているためで、
          これは仕様です。採点は終了後にまとめて表示されます。
        </p>
      )}
    </>
  );
}
