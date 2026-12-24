import { spyOn } from "bun:test";
import { join, resolve } from "node:path";
import { type CodeRouteRequest, CodeRouteResponseSchema, generateCodeSdk } from "@k2b/cloud/code";
import { z } from "zod";
import * as downloads from "./file-download";

/** Run the Fibel example through the SDK. Stand in for the worker and the download ticket store. */
export async function deliveryKit(root: string) {
  const docs = await Bun.file(resolve(import.meta.dir, "../../../../docs-site/docs/en/platform/code-files-and-pages.md")).text();
  const block = (name: string) => docs.split(`<!-- code-delivery-${name} -->`)[1]!.split("```ts\n")[1]!.split("```")[0]!;
  const source = block("kit").replace("export default app;", block("hint")).replace('"@sdk"', '"./sdk.js"');
  await Bun.write(join(root, "sdk.js"), generateCodeSdk([], { mode: "personal" }).runtime);
  await Bun.write(join(root, "delivery.mjs"), source + '\nexport { __codeSdk } from "./sdk.js";');
  const { __codeSdk } = await import(join(root, "delivery.mjs"));
  let ticket: Parameters<typeof downloads.offerCodeDownload>[0] | null = null;
  const offer = spyOn(downloads, "offerCodeDownload").mockImplementation(async (next) => {
    ticket = next;
    return "/code/c_kultur/~download/receipt";
  });
  const take = spyOn(downloads, "takeCodeDownload").mockImplementation(async (key, codeId, binding) => {
    if (key !== "receipt" || ticket?.codeId !== codeId || ticket.binding !== binding) return null;
    const value = ticket;
    ticket = null;
    return value;
  });
  return {
    submissions: [] as string[],
    uploads: [] as string[],
    async run(entrypoint: string, request: CodeRouteRequest, upload?: ReadableStream<Uint8Array> | null) {
      if (request.path === "/annahme") this.submissions.push(request.body);
      if (upload) this.uploads.push(await new Response(upload).text());
      const result: unknown = await __codeSdk.run(entrypoint, request);
      const file = z.object({ kind: z.literal("file"), body: z.instanceof(ReadableStream) }).safeParse(result);
      const answer =
        file.success && typeof result === "object"
          ? { ...result, body: Buffer.from(await new Response(file.data.body).arrayBuffer()).toString("base64") }
          : result;
      return { ...CodeRouteResponseSchema.parse(answer), reads: [] };
    },
    mockRestore() {
      offer.mockRestore();
      take.mockRestore();
    },
  };
}
