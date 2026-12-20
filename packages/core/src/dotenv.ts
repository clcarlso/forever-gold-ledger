import { existsSync } from "node:fs";
import path from "node:path";

/** Find the repository root (the folder with pnpm-workspace.yaml), starting from `from`. */
export function findRepoRoot(from: string = process.cwd()): string {
  if (process.env.FGL_ROOT) return process.env.FGL_ROOT;
  let dir = path.resolve(/*turbopackIgnore: true*/ from);
  for (;;) {
    if (existsSync(/*turbopackIgnore: true*/ path.join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(/*turbopackIgnore: true*/ from);
    dir = parent;
  }
}

/** Load <repo root>/.env into process.env without overriding values already set. */
export function loadDotEnv(root: string = findRepoRoot()): void {
  const file = path.join(root, ".env");
  if (existsSync(/*turbopackIgnore: true*/ file)) process.loadEnvFile(/*turbopackIgnore: true*/ file);
}

/** Make a relative pglite:// directory relative to the repo root, so every app shares it. */
export function resolveDatabaseUrl(url: string, root: string = findRepoRoot()): string {
  if (!url.startsWith("pglite://")) return url;
  const target = url.slice("pglite://".length);
  if (target === "memory" || target === "" || path.isAbsolute(target)) return url;
  return `pglite://${path.resolve(root, target)}`;
}
