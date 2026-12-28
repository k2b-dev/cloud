// Trusted loader host. Never include this module in the dynamic worker's module map.
import { WorkerEntrypoint } from "cloudflare:workers";
import consoleSource from "console-source";

// Garbage counts towards the memory limit of the process, and V8 on its own collects it too late while the content of a
// large file passes through. So this isolate and that of the script collect at the steps of a file, and only then.
const collect = globalThis.gc;
const FILE_STEP = "runtime.file";
let fileSteps = 0;

export class Cloud extends WorkerEntrypoint {
  async call(operation, input, body) {
    let result;
    if (operation === FILE_STEP && fileSteps++ % 8 === 0) collect();
    try {
      const call = JSON.stringify({ runId: this.ctx.props.runId, operation, input });
      const response = await this.env.BRIDGE.fetch("http://bridge/call", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: this.env.CAPABILITY, ...(body && { "X-Code-Call": call }) },
        // The content of a file passes through as a stream, so this process never holds it.
        body: body ?? call,
      });
      if (!response.ok) throw new Error("runner_bridge_unavailable");
      result = await response.json();
      if (
        result === null ||
        typeof result !== "object" ||
        typeof result.ok !== "boolean" ||
        (!result.ok && (result.error === null || typeof result.error !== "object" || typeof result.error.code !== "string"))
      ) {
        throw new Error("runner_bridge_unavailable");
      }
    } catch {
      // The supervisor may close an oversized upload before workerd reads its 413.
      // Code sees one stable code, never transport details.
      throw Object.assign(new Error("The Code bridge is unavailable."), { code: "runner_bridge_unavailable", status: 503 });
    }
    if (!result.ok) throw Object.assign(new Error("The Code call was refused."), result.error);
    return result.data;
  }
}

export default {
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname === "/ping") return new Response("pong");
    const { runId, source, entrypoint, input, modules, outputLimits } = await request.json();
    // load() is unnamed: every attempt gets a fresh isolate, even for an identical bundle.
    const worker = env.LOADER.load({
      compatibilityDate: "2026-10-01",
      compatibilityFlags: ["disallow_importable_env", "nodejs_compat_do_not_populate_process_env", "disable_nodejs_fs_module"],
      mainModule: "entry.js",
      modules: {
        ...modules,
        "bundle.js": source,
        "console.js": consoleSource,
        "entry.js": `import {WorkerEntrypoint} from 'cloudflare:workers';
          import {createCodeConsole} from './console.js';
          // The script's modules load after this one, so they never see the function.
          const collect = globalThis.gc;
          globalThis.gc = undefined;
          let fileSteps = 0;
          const collectForFile = () => {
            // Now and then thoroughly, which also gives free pages back.
            if (fileSteps++ % 32 === 0) collect({ type: 'major', execution: 'sync', flavor: 'last-resort' });
            else collect();
          };
          export default class extends WorkerEntrypoint {
            async fetch(request) {
              const { entrypoint: name, input } = await request.json();
              const output = ${outputLimits ? `createCodeConsole(this.env.cloud, ${JSON.stringify(outputLimits)})` : "null"};
              // Runtime adapters install their forwarding methods on this isolate-local copy.
              if (output) globalThis.console = { ...output.console };
              let streaming = false;
              try {
                const bundle = await import('./bundle.js');
                if (typeof bundle[name] !== 'function') throw new Error('missing_entrypoint');
                const result = await bundle[name](input, Object.freeze(Object.create(null, {
                  call: {value: (operation, input, body) => {
                    if (operation === ${JSON.stringify(FILE_STEP)}) collectForFile();
                    return this.env.cloud.call(operation, input, body);
                  }},
                  logger: {value: output?.logger},
                })));
                if (result?.kind === 'file' && result.body instanceof ReadableStream) {
                  streaming = true;
                  const reader = result.body.getReader();
                  let finished = false;
                  const finish = async () => { if (!finished) { finished = true; await output?.finish(); } };
                  return new Response(new ReadableStream({
                    async pull(controller) {
                      try {
                        const part = await reader.read();
                        if (part.done) { await finish(); controller.close(); }
                        else controller.enqueue(part.value);
                      } catch (error) { output?.error(error); await finish(); controller.error(error); }
                    },
                    async cancel() { try { await reader.cancel(); } finally { await finish(); } },
                  }, { highWaterMark: 0 }), { headers: { 'X-Code-File': JSON.stringify({ ...result, body: '' }) } });
                }
                return Response.json(result ?? null);
              } catch (error) {
                // Only sandbox-originated text goes to the separate, bounded output channel.
                // The host's terminal HTTP response remains payload-free, even for exceptions.
                output?.error(error);
                throw error;
              } finally { if (!streaming) await output?.finish(); }
            }
          }`,
      },
      env: { cloud: ctx.exports.Cloud({ props: { runId } }) },
      globalOutbound: null,
    });
    try {
      return await worker
        .getEntrypoint()
        .fetch(new Request("http://code/run", { method: "POST", body: JSON.stringify({ entrypoint, input }) }));
    } catch {
      return new Response("{}", { status: 500 });
    }
  },
};
