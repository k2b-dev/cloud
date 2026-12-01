import { redis } from "@k2b/cloud";
import { CodeRouteResponseSchema } from "@k2b/cloud/code";
import { z } from "zod";
import { CodeFileTransferSchema, offerCodeFile } from "./file-channel";

const TicketSchema = z.object({
  codeId: z.string(),
  binding: z.string(),
  head: CodeRouteResponseSchema,
  file: CodeFileTransferSchema.optional(),
  reads: z.unknown(),
  route: z.object({ public: z.boolean(), audience: z.literal("owner-data").optional() }),
});
type Ticket = z.infer<typeof TicketSchema>;
const key = (token: string) => `core:code-download:${token}`;
export const codeDownloadBinding = (session: string | undefined, actor: string | undefined) =>
  new Bun.CryptoHasher("sha256").update(JSON.stringify([session ?? null, actor ?? null])).digest("hex");

/** Only the Cloud host receives this one-use URL; it redeems the existing run, never executes it again. */
export async function offerCodeDownload(ticket: Ticket, timeoutMs: number) {
  const token = crypto.randomUUID();
  await redis.send("SET", [key(token), JSON.stringify(TicketSchema.parse(ticket)), "PX", String(timeoutMs)]);
  if (ticket.file) await offerCodeFile(ticket.file, timeoutMs);
  return `/code/${encodeURIComponent(ticket.codeId)}/~download/${token}`;
}
export async function takeCodeDownload(token: string, codeId: string, binding: string) {
  const raw = await redis.get(key(token));
  if (!raw) return null;
  const ticket = TicketSchema.parse(JSON.parse(raw));
  if (ticket.codeId !== codeId || ticket.binding !== binding) return null;
  const taken = await redis.send("EVAL", [
    `if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end redis.call('DEL',KEYS[1]); return 1`,
    "1",
    key(token),
    raw,
  ]);
  return taken === 1 ? ticket : null;
}
