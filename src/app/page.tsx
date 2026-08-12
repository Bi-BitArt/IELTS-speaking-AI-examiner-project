import ExamRoom from "@/components/ExamRoom";

export default function Home() {
  return (
    <main>
      <h1>AI Examiner</h1>
      <p className="subtitle">
        IELTS Speaking Part 1 — リアルタイム試験官プロトタイプ
      </p>
      <ExamRoom />
    </main>
  );
}
