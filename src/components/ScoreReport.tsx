"use client";

import type { SessionMetrics } from "@/lib/metrics";
import type { CriterionId, ScoringResult } from "@/lib/scoring";

export interface ScoreResponse {
  result: ScoringResult;
  metrics: SessionMetrics;
}

const CRITERION_LABEL: Record<CriterionId, string> = {
  FC: "Fluency & Coherence",
  LR: "Lexical Resource",
  GRA: "Grammatical Range & Accuracy",
};

const CONFIDENCE_LABEL = {
  high: "確度 高",
  medium: "確度 中",
  low: "確度 低（サンプル不足）",
} as const;

export default function ScoreReport({
  data,
}: {
  data: ScoreResponse;
  transcript?: string;
}) {
  const { result, metrics } = data;
  const h = result.hesitationSummary;
  const totalHesitation = h.contentCount + h.languageCount + h.unclearCount;

  return (
    <section>
      <h2>採点結果</h2>

      <div className="band-grid">
        {result.criteria.map((c) => (
          <div className="band-card" key={c.criterion}>
            <div className="label">{c.criterion}</div>
            <div className="value">{c.band}</div>
            <div className="conf">{CONFIDENCE_LABEL[c.confidence]}</div>
          </div>
        ))}
      </div>

      <p className="subtitle">{result.overallComment}</p>

      {/* 詰まりの種別 — Band 7 と 8 を分ける指標 */}
      <h2>詰まりの内訳</h2>
      <p style={{ fontSize: "0.87rem", color: "var(--muted)" }}>
        Band 8 では言い淀みの大半が「何を言うか」を考えるためのもので、
        「どう言うか」を探すための詰まりは稀とされます。ここが 7 と 8 を分けます。
      </p>

      {totalHesitation > 0 ? (
        <>
          <div className="hesitation-bar">
            {h.contentCount > 0 && (
              <div
                style={{
                  width: `${(h.contentCount / totalHesitation) * 100}%`,
                  background: "var(--ok)",
                }}
              >
                内容 {h.contentCount}
              </div>
            )}
            {h.languageCount > 0 && (
              <div
                style={{
                  width: `${(h.languageCount / totalHesitation) * 100}%`,
                  background: "var(--warn)",
                }}
              >
                言語 {h.languageCount}
              </div>
            )}
            {h.unclearCount > 0 && (
              <div
                style={{
                  width: `${(h.unclearCount / totalHesitation) * 100}%`,
                  background: "var(--muted)",
                }}
              >
                不明 {h.unclearCount}
              </div>
            )}
          </div>
          <p style={{ fontSize: "0.87rem" }}>{h.interpretation}</p>

          <h3>言語詰まりと判定された箇所</h3>
          {result.hesitationAnalysis.filter((e) => e.type === "language")
            .length === 0 ? (
            <p style={{ fontSize: "0.87rem", color: "var(--muted)" }}>
              なし。
            </p>
          ) : (
            result.hesitationAnalysis
              .filter((e) => e.type === "language")
              .map((e, i) => (
                <div className="obs" data-polarity="supports_lower" key={i}>
                  <div className="feature">
                    Turn {e.turnIndex} — {e.durationMs}ms
                  </div>
                  <blockquote>…{e.precedingText} [pause]</blockquote>
                  <div className="comment">{e.evidence}</div>
                </div>
              ))
          )}
        </>
      ) : (
        <p style={{ fontSize: "0.87rem", color: "var(--muted)" }}>
          250ms 以上のポーズが検出されませんでした。
        </p>
      )}

      {/* 項目別の詳細 */}
      {result.criteria.map((c) => (
        <div key={c.criterion}>
          <h2>
            {CRITERION_LABEL[c.criterion]} — {c.band}
          </h2>
          <p style={{ fontSize: "0.87rem" }}>{c.bandJustification}</p>

          {/* 数字がどう出たかを検算できるようにしておく */}
          <table className="metric-table">
            <tbody>
              <tr>
                <th>範囲から見たバンド</th>
                <td>{c.evidenceTally.rangeBand}</td>
                <th>加点証拠</th>
                <td>{c.evidenceTally.creditCount} 件</td>
              </tr>
              <tr>
                <th>正確性から見たバンド</th>
                <td>{c.evidenceTally.accuracyBand}</td>
                <th>誤り</th>
                <td>{c.evidenceTally.errorCount} 件</td>
              </tr>
              <tr>
                <th>エラーフリー文</th>
                <td colSpan={3}>
                  {c.evidenceTally.errorFreeSentences} / {c.evidenceTally.totalSentences} 文
                </td>
              </tr>
            </tbody>
          </table>
          <p style={{ fontSize: "0.78rem", color: "var(--muted)" }}>
            バンドは範囲と正確性の<strong>低いほう</strong>が採用されます。片方が高くても、もう片方を救済しません。
          </p>

          {c.observations.map((o, i) => (
            <div className="obs" data-polarity={o.polarity} key={i}>
              <div className="feature">
                {o.feature} — Turn {o.turnIndex}
              </div>
              <blockquote>&ldquo;{o.quote}&rdquo;</blockquote>
              <div className="comment">{o.comment}</div>
            </div>
          ))}

          <div className="limiting">
            <strong>次の半バンドを阻んでいるもの:</strong> {c.limitingFactor}
          </div>
        </div>
      ))}

      {/* 実測値 */}
      <h2>実測値</h2>
      <p style={{ fontSize: "0.87rem", color: "var(--muted)" }}>
        音声から直接算出した数値です。モデルの推測ではありません。
      </p>

      <table className="metric-table">
        <tbody>
          <tr>
            <th>発話速度（ポーズ込み）</th>
            <td>{metrics.overall.speechRateWpm} wpm</td>
          </tr>
          <tr>
            <th>調音速度（ポーズ除く）</th>
            <td>{metrics.overall.articulationRateWpm} wpm</td>
          </tr>
          <tr>
            <th>発声時間比率</th>
            <td>{(metrics.overall.phonationRatio * 100).toFixed(1)}%</td>
          </tr>
          <tr>
            <th>平均連続発話長</th>
            <td>{metrics.overall.meanLengthOfRun} 語</td>
          </tr>
          <tr>
            <th>1秒以上のポーズ</th>
            <td>{metrics.overall.longPauseCount} 回</td>
          </tr>
          <tr>
            <th>フィラー率</th>
            <td>{metrics.overall.fillerRatePer100Words} / 100語</td>
          </tr>
          <tr>
            <th>総語数</th>
            <td>{metrics.overall.totalWords} 語</td>
          </tr>
        </tbody>
      </table>

      <h3>ターン別</h3>
      <table className="metric-table">
        <thead>
          <tr>
            <th>#</th>
            <th>語数</th>
            <th>発話速度</th>
            <th>調音速度</th>
            <th>応答開始まで</th>
            <th>長いポーズ</th>
          </tr>
        </thead>
        <tbody>
          {metrics.turns.map((t) => (
            <tr key={t.index}>
              <td>{t.index}</td>
              <td>{t.wordCount}</td>
              <td>{t.speechRateWpm}</td>
              <td>{t.articulationRateWpm}</td>
              <td>{t.responseLatencyMs}ms</td>
              <td>{t.longPauseCount}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <p className="notice">
        発音（Pronunciation）はこのプロトタイプの対象外です。
        4項目のうち3項目のみを採点しています。
      </p>
    </section>
  );
}
