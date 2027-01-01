import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { aiModelCatalog } from "@k2b/cloud/ai/admin";
import { type AiModelPricing, type AiProvider, AiProviderTypeSchema } from "@k2b/cloud/shared";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../../scripts/fixtures/test-infra";
import { aiAreaMessages } from "./messages";
import { modelRefused, variantRefused } from "./refusals";

const admin = "c3000000-0000-4000-8000-000000000011";
const t = aiAreaMessages.resolve(["en"]).t;
const prices: Record<"text" | "audio", (AiModelPricing | null)[]> = {
  text: [null, { inputPerMillion: 0, outputPerMillion: 0 }, { inputPerMillion: 1, outputPerMillion: 2 }],
  audio: [null, { audioPerSecond: 0.1 }],
};

let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
databaseSuite()("Administration › KI: what the form of a model refuses (integration)", () => {
  const providers: AiProvider[] = [];
  beforeAll(async () => {
    database = await useMigratedDatabase("core_admin_ai_refusals");
    await sql`INSERT INTO auth.users(id,uid,provider,profile,admin,display_name) VALUES(${admin}::uuid,'ai-admin','local','user',true,'Ada Admin')`;
    for (const type of AiProviderTypeSchema.options)
      for (const dataBoundary of ["hosted", "restricted"] as const)
        providers.push(
          await aiModelCatalog.createProvider(
            { id: `demo-${type}-${dataBoundary}`, type, label: "Demo", baseUrl: "https://ki.example.org/v1", dataBoundary },
            admin,
          ),
        );
  }, 180_000);
  afterAll(() => database.drop());

  /** The code the catalog refuses a new model with. The same model twice makes every try end, so none is stored. */
  const refusedByServer = async (provider: AiProvider, model: Parameters<typeof aiModelCatalog.createModels>[1][number]) => {
    const code = await aiModelCatalog.createModels(provider.id, [model, model], admin).then(
      () => "stored",
      (error: { code?: string }) => error.code,
    );
    expect(["id_taken", "invalid_configuration", "restricted_boundary"]).toContain(code ?? "");
    return code !== "id_taken";
  };

  test("is exactly what the server refuses about type, limits and prices", async () => {
    let compared = 0;
    for (const provider of providers)
      for (const kind of ["chat", "decision", "transcription", "live-transcription"] as const)
        for (const contextWindow of [null, 8000])
          for (const maxOutputTokens of kind === "decision" ? [null] : [null, 4000])
            for (const pricing of prices[kind.endsWith("transcription") ? "audio" : "text"]) {
              const capabilities = kind === "transcription" || kind === "live-transcription" ? [kind] : [];
              const model = { label: "Demo", providerModel: "vendor/demo", kind, capabilities, contextWindow, maxOutputTokens, pricing };
              const form = Object.keys(modelRefused(t, model, { provider, variants: [], slots: [] })).length > 0;
              const about = { provider: provider.id, kind, contextWindow, maxOutputTokens, pricing };
              expect({ ...about, refused: form }).toEqual({ ...about, refused: await refusedByServer(provider, { ...model, id: "demo" }) });
              compared++;
            }
    expect(compared).toBeGreaterThan(300);
  }, 60_000);

  test("and what the dialog of a variant refuses about its model, its limit and its price", async () => {
    const provider = providers.find((one) => one.type === "openai-compatible")!;
    const free = { inputPerMillion: 0, outputPerMillion: 0 };
    const priced = { inputPerMillion: 1, outputPerMillion: 2 };
    let stored = 0;
    let compared = 0;
    for (const kind of ["chat", "decision", "transcription"] as const)
      for (const contextWindow of [null, 8000])
        for (const limits of [{}, { maxOutputTokens: 4000 }, { outputTokenLimit: 4000 }])
          for (const pricing of kind === "transcription" ? prices.audio : prices.text) {
            const capabilities = kind === "transcription" ? [kind] : [];
            const input = {
              id: `demo-${stored++}`,
              label: "Demo",
              providerModel: "vendor/demo",
              kind,
              capabilities,
              contextWindow,
              pricing,
            };
            // only a model the catalog takes can get a variant
            const [model] = await aiModelCatalog.createModels(provider.id, [{ ...input, ...limits }], admin).catch(() => []);
            if (!model) continue;
            const { variants } = await aiModelCatalog.modelDetail(model.id);
            for (const own of [null, free, priced])
              for (const maxOutputTokens of [null, 2000]) {
                const variant = { label: "Quick", pricing: own, maxOutputTokens };
                const refusedNew =
                  Object.keys(variantRefused(t, { ...variant, slug: `quick-${compared}` }, { ...model, variants })).length > 0;
                const refusedStored = Object.keys(variantRefused(t, variant, { ...model, variants })).length > 0;
                const refused = (step: Promise<unknown>) =>
                  step.then(
                    () => false,
                    (error: { code?: string }) => {
                      expect(error.code).toBe("invalid_configuration");
                      return true;
                    },
                  );
                const about = { kind, contextWindow, limits, pricing, own, maxOutputTokens };
                expect({ ...about, refusedNew, refusedStored }).toEqual({
                  ...about,
                  refusedNew: await refused(aiModelCatalog.createVariant(model.id, { ...variant, slug: `quick-${compared}` }, admin)),
                  refusedStored: await refused(
                    aiModelCatalog
                      .variant(model.id)
                      .then((standard) => aiModelCatalog.updateVariant(model.id, variant, standard.revision, admin)),
                  ),
                });
                compared++;
              }
          }
    expect(compared).toBeGreaterThan(100);
  }, 60_000);
});
