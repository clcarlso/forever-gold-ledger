import { createRuntime } from "@fgl/commands";
const { handle, env } = await createRuntime();
console.log(`Database ready (${handle.kind}); provider ${env.MARKET_PROVIDER}.`);
await handle.close();
