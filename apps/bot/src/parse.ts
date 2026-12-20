import { findCommand, type Invocation } from "@fgl/commands";

/**
 * Parse a slash-command line like Discord would send it:
 *   /price item:Copper Bar quantity:55
 *   /craft record recipe:Smelt Bronze crafts:3
 */
export function parseCommandLine(line: string, caller: Invocation["caller"], interactionId: string): Invocation {
  const trimmed = line.trim().replace(/^\//, "");
  const firstColon = trimmed.search(/\s\w+:/);
  const head = (firstColon === -1 ? trimmed : trimmed.slice(0, firstColon)).trim().split(/\s+/);
  const rest = firstColon === -1 ? "" : trimmed.slice(firstColon);
  const [name = "", subcommand] = head;
  const spec = findCommand(name);
  if (!spec) throw new Error(`Unknown command /${name}`);
  if (spec.subcommands && !subcommand) throw new Error(`/${name} needs a subcommand: ${spec.subcommands.map((s) => s.name).join(", ")}`);
  if (spec.subcommands && !spec.subcommands.some((s) => s.name === subcommand)) throw new Error(`Unknown subcommand ${subcommand}`);
  const options: Record<string, string> = {};
  for (const part of rest.split(/\s(?=\w+:)/)) {
    const m = part.trim().match(/^(\w+):(.*)$/s);
    if (m) options[m[1]!] = m[2]!.trim().replace(/^"(.*)"$/, "$1");
  }
  const optionSpecs = spec.subcommands ? spec.subcommands.find((s) => s.name === subcommand)!.options : (spec.options ?? []);
  for (const key of Object.keys(options)) {
    if (!optionSpecs.some((o) => o.name === key)) throw new Error(`/${name}${subcommand ? ` ${subcommand}` : ""} has no option "${key}"`);
  }
  for (const o of optionSpecs) if (o.required && options[o.name] === undefined) throw new Error(`Missing required option ${o.name}`);
  return { name, subcommand, options, interactionId, caller };
}
