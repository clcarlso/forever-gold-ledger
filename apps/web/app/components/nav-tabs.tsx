"use client";

import { usePathname } from "next/navigation";

const TABS = [
  { href: "/", label: "Overview" },
  { href: "/ledger", label: "Ledger" },
  { href: "/market", label: "Prices" },
  { href: "/economy", label: "Economy" },
  { href: "/data", label: "Import / export" },
];

/** The header tabs, with the open one lit. Item pages belong to Prices. */
export function NavTabs() {
  const path = usePathname();
  const current = path.startsWith("/items/") ? "/market" : path;
  return (
    <nav>
      {TABS.map((t) => (
        <a key={t.href} href={t.href} aria-current={t.href === current ? "page" : undefined}>{t.label}</a>
      ))}
    </nav>
  );
}
