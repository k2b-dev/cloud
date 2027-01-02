import { sql } from "../runtime/clients";
import { inBrowser } from "./agents/chat-access.test-fixture";
import { aiDictations } from "./dictations";
import { aiModelFixture } from "./model-fixture";

/** The smallest sound that Cloud takes for a recording. `mark` makes one differ from another. */
export const spoken = (mark = 0): Uint8Array<ArrayBuffer> => {
  const sound = new Uint8Array(44);
  sound.set(new TextEncoder().encode("RIFF"));
  sound.set(new TextEncoder().encode("WAVE"), 8);
  sound[43] = mark;
  return sound;
};

/** A model for recordings that everybody signed in may use. */
export const allowAudioModel = async (modelId: string): Promise<void> => {
  await sql`INSERT INTO ai.model_access_resources (model_id) VALUES (${modelId})`;
  await sql`WITH entry AS (INSERT INTO auth.access (authenticated_only, permission) VALUES (true, 'read') RETURNING id)
    INSERT INTO ai.model_access (model_id, access_id) SELECT ${modelId}, id FROM entry`;
};
export const audioModel = (modelId: string) =>
  aiModelFixture({
    id: modelId,
    modelId,
    providerId: modelId,
    model: modelId,
    provider: "openai-compatible",
    baseURL: "https://audio.example.test/v1",
    capabilities: ["transcription"],
  });

/** What this person recorded in their browser. `done`: its text is there. */
export const record = async (
  conversationId: string,
  userId: string,
  { modelId, mark, done }: { modelId: string; mark?: number; done?: string },
) => {
  const authority = await inBrowser(userId);
  const dictation = await aiDictations.start({
    authority,
    conversationId,
    operationId: crypto.randomUUID(),
    bytes: spoken(mark),
    resolveModel: async () => ({
      profile: audioModel(modelId),
      provider: { name: "test", model: "test", transcribe: async () => ({ text: "Memo" }) },
    }),
  });
  const [row] = await sql<{ id: string }[]>`SELECT id FROM ai.dictations WHERE short_id = ${dictation.id}`;
  if (done !== undefined) await sql`UPDATE ai.dictations SET status = 'succeeded', result = ${done} WHERE id = ${row!.id}::uuid`;
  return { ...dictation, rowId: row!.id, authority, conversationId };
};
