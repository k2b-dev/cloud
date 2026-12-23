import { z } from "zod";
import { type Block, ViewFormSchema } from "../blocks/schema";
import { viewForm } from "../blocks/view-form";
import { capabilityValueDigest } from "../capabilities/calls";
import { DASHBOARD_WIDGET_SIZES } from "../contracts/widget-limits";
import { redis } from "../runtime/clients";
import type { RequestAuthority } from "../server";

const placementSchema = z.discriminatedUnion("host", [
  z.strictObject({ host: z.literal("preview") }),
  z.strictObject({ host: z.literal("widget"), size: z.enum(DASHBOARD_WIDGET_SIZES) }),
]);
const issuedSchema = z.strictObject({
  appId: z.string(),
  placement: placementSchema,
  form: ViewFormSchema,
  review: z.strictObject({ token: z.uuid(), input: z.string(), snapshot: z.string() }).optional(),
});
export type IssuedForm = z.infer<typeof issuedSchema>;

// Match the interactive confirmation window. Neither looking up nor reviewing a form extends it.
const FORM_SECONDS = 15 * 60;

function formKey(authority: RequestAuthority, id: string) {
  const proof = authority.credentialProof;
  const subject = authority.accessSubject;
  if (authority.credentialKind !== "session" || proof?.kind !== "session" || subject.type !== "user" || subject.userId !== proof.userId)
    return;
  const owner = capabilityValueDigest([proof.userId, proof.sid, proof.authEpoch]);
  return `view-form:v1:${owner}:${id}`;
}

/** Keep only the validated form. Never retain the reader's data, other blocks or credentials. */
export async function issueViewForm(
  authority: RequestAuthority,
  appId: string,
  placement: IssuedForm["placement"],
  blocks: readonly Block[],
): Promise<string | undefined> {
  const form = viewForm(blocks);
  if (!form) return;
  const id = crypto.randomUUID();
  const key = formKey(authority, id);
  if (!key) return;
  await redis.set(key, JSON.stringify({ appId, placement, form }), "EX", FORM_SECONDS);
  return id;
}

/** Reads are repeatable for validation and review. A single atomic take precedes execution. */
export async function readIssuedForm(authority: RequestAuthority, id: string) {
  const key = formKey(authority, id);
  if (!key) return;
  const encoded = await redis.get(key);
  if (!encoded) return;
  const issued = issuedSchema.parse(JSON.parse(encoded));
  // Replace only the exact snapshot read above. A late review cannot revive a spent
  // form, nor can a confirmation consume a newer review from a second tab.
  const change = async (next?: string) => {
    const script = `if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end
      if ARGV[2] then redis.call("SET", KEYS[1], ARGV[2], "KEEPTTL")
      else redis.call("DEL", KEYS[1]) end
      return 1`;
    return (await redis.send("EVAL", [script, "1", key, encoded, ...(next ? [next] : [])])) === 1;
  };
  return {
    issued,
    async review(input: string, snapshot: string) {
      const token = crypto.randomUUID();
      const next = JSON.stringify({ ...issued, review: { token, input, snapshot } });
      return (await change(next)) ? token : undefined;
    },
    take: () => change(),
  };
}
