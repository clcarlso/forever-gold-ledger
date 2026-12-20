import "./globals.css";
import type { ReactNode } from "react";

export const metadata = { title: "Forever Gold Ledger", robots: { index: false } };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header>
          <strong>Forever Gold Ledger</strong>
          <a href="/">Portfolio</a>
          <a href="/activity">Activity</a>
          <a href="/data">Import / export</a>
          <span style={{ marginLeft: "auto" }}>
            <a href="/api/auth/logout">Sign out</a>
          </span>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
