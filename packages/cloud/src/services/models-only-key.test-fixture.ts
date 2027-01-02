import { createHash } from "node:crypto";
import { AI_INFERENCE_SCOPE } from "../contracts/shared";
import { sql } from "../runtime/clients";

/** Turns a key into one from before that was only for AI models: with its scope and its own digest. Nothing creates one any more. */
export const makeModelsOnlyKey = async <Key extends { token: string; credential: { id: string } }>(key: Key): Promise<Key> => {
  const secret = key.token.split("_")[2]!;
  const digest = createHash("sha256").update(`${AI_INFERENCE_SCOPE}:${secret}`).digest("hex");
  await sql`UPDATE auth.service_account_credentials
    SET scopes = ARRAY[${AI_INFERENCE_SCOPE}]::text[], secret_hash = ${`sha256:${digest}`} WHERE id = ${key.credential.id}::uuid`;
  return key;
};
