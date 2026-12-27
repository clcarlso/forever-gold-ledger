import "@fontsource/open-sans/400.css";
import "@fontsource/open-sans/700.css";
import "@fontsource/philosopher/700.css";
import "./globals.css";
import type { ReactNode } from "react";
import { optionalSession } from "../lib/server";
import { NavTabs } from "./components/nav-tabs";

export const metadata = { title: "Forever Gold Ledger", robots: { index: false } };
export const viewport = { width: "device-width", initialScale: 1, themeColor: "#120f0c" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const session = await optionalSession();
  return (
    <html lang="en">
      <body>
        <header>
          <a href="/" className="brand">Forever Gold Ledger</a>
          {session && (
            <NavTabs />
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
