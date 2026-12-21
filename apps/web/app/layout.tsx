import "./globals.css";
import type { ReactNode } from "react";
import { optionalSession } from "../lib/server";

export const metadata = { title: "Forever Gold Ledger", robots: { index: false } };
export const viewport = { width: "device-width", initialScale: 1, themeColor: "#14161a" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const session = await optionalSession();
  return (
    <html lang="en">
      <body>
        <header>
          <a href="/" className="brand">Forever Gold Ledger</a>
          {session && (
            <nav>
              <a href="/">Overview</a>
              <a href="/ledger">Ledger</a>
              <a href="/market">Prices</a>
              <a href="/economy">Economy</a>
              <a href="/data">Import / export</a>
            </nav>
          )}
          {session && (
            <span className="who">
              {session.name}
              <a href="/api/auth/logout">Sign out</a>
            </span>
          )}
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
