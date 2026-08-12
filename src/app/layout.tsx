import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "AI Examiner — IELTS Speaking Part 1",
  description: "IELTS Speaking Part 1 のリアルタイム試験官プロトタイプ",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="ja">
      <body>{children}</body>
    </html>
  );
}
