/**
 * Local harness: runs the real slash-command handlers against a database
 * (in-memory PGlite by default) seeded from the fixture. No Discord needed.
 *
 *   pnpm cli "/price item:Copper Bar quantity:55"
 *   pnpm cli --script apps/bot/demo/cycle.txt
 *   pnpm cli            (interactive)
 *   pnpm cli --fixture  (bundled sample data, in memory: demos)
 */
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { execute, renderText, createRuntime } from "@fgl/commands";
import { loadDotEnv } from "@fgl/core";
import { parseCommandLine } from "./parse";

const args = process.argv.slice(2);
let scriptFile: string | undefined;
let user = "cli-user";
let fixture = false;
const lines: string[] = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === "--script") scriptFile = args[++i];
  else if (a === "--user") user = args[++i]!;
  else if (a === "--fixture") fixture = true;
  else lines.push(a);
}

loadDotEnv();
const overrides: Record<string, string> = {};
if (!process.env.DATABASE_URL) overrides.DATABASE_URL = "pglite://memory";
// --fixture: the bundled sample data (demo script), always in memory so it never touches your database.
if (fixture) Object.assign(overrides, { MARKET_PROVIDER: "fixture", DATABASE_URL: "pglite://memory" });
const { commandEnv, handle } = await createRuntime(overrides);
let seq = 0;
const caller = { discordUserId: user, displayName: user, guildId: process.env.DISCORD_GUILD_ID ?? "cli-guild" };

async function run(line: string): Promise<boolean> {
  const text = line.trim();
  if (!text || text.startsWith("#")) return true;
  console.log(`\n> ${text}`);
  try {
    const inv = parseCommandLine(text, caller, `cli-${Date.now()}-${++seq}`);
    const reply = await execute(commandEnv, inv);
    console.log(renderText(reply));
    return !reply.embeds.some((e) => e.title === "Couldn't do that");
  } catch (err) {
    console.log(`error: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

let failures = 0;
if (scriptFile) for (const l of readFileSync(scriptFile, "utf8").split("\n")) failures += (await run(l)) ? 0 : 1;
for (const l of lines) failures += (await run(l)) ? 0 : 1;
if (!scriptFile && lines.length === 0) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  console.log("Forever Gold Ledger CLI. Type a slash command (e.g. /deals), or 'exit'.");
  for (;;) {
    const l = await rl.question("> ");
    if (l.trim() === "exit") break;
    await run(l);
  }
  rl.close();
}
await handle.close();
process.exitCode = failures && process.env.CLI_STRICT ? 1 : 0;
