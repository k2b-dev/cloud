/**
 * The quality gate's own process: one page's HTML on stdin, its findings as JSON on stdout. The parent bounds its
 * memory and CPU time and kills it at the deadline (`page-gate.ts`); nothing here reaches the network or a secret.
 */
import { analyzeCodePage } from "./page-gate-analysis";

// A second wall behind the DOM's own refusal: this process has no network at all.
const offline = () => {
  throw new Error("code_page_gate_offline");
};
globalThis.fetch = Object.assign(offline, { preconnect: offline });

const body = await new Response(Bun.stdin.stream()).text();
process.stdout.write(JSON.stringify(await analyzeCodePage(body)));
process.exit(0);
