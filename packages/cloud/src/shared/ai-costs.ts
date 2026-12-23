import { estimateCost } from "@k2b/nessi/ai";
import { z } from "zod";

/** Reference prices share one accounting unit (EUR recommended). */
export const AiPriceSchema = z.number().finite().nonnegative().max(1_000_000).multipleOf(0.000001);
export const AiTokenPricingSchema = z
  .object({
    inputPerMillion: AiPriceSchema,
    outputPerMillion: AiPriceSchema,
    /** Price of input tokens read from the provider cache; omission uses the ordinary input price. */
    cacheReadPerMillion: AiPriceSchema.optional(),
    cacheWritePerMillion: AiPriceSchema.optional(),
  })
  .strict()
  .transform(({ cacheReadPerMillion, ...price }) => ({
    ...price,
    // Cache prices are hidden in the ordinary price editor. Lowering the input
    // price must remain saveable and use that lower ordinary rate as fallback.
    ...(cacheReadPerMillion !== undefined && cacheReadPerMillion <= price.inputPerMillion ? { cacheReadPerMillion } : {}),
  }));
export const AiModelPricingSchema = z.union([AiTokenPricingSchema, z.object({ audioPerSecond: AiPriceSchema }).strict()]);
export type AiModelPricing = z.infer<typeof AiModelPricingSchema>;

/** Explicit free prices are measured as zero and need no spending guard. */
export const hasBillableAiPricing = (pricing: AiModelPricing | undefined | null): boolean =>
  !!pricing &&
  ("audioPerSecond" in pricing
    ? pricing.audioPerSecond > 0
    : pricing.inputPerMillion > 0 || pricing.outputPerMillion > 0 || (pricing.cacheWritePerMillion ?? 0) > 0);

/** Integer picounits: six decimal places in prices, divided by a million tokens. */
export function aiCostUnits(pricing: AiModelPricing, input: number, output: number, cacheRead = 0, cacheWrite = 0): bigint {
  if (![input, output, cacheRead, cacheWrite].every(Number.isSafeInteger)) throw new Error("AI token counts must be safe integers.");
  const cost = estimateCost({ currency: "units", ...AiTokenPricingSchema.parse(pricing) }, { input, output, cacheRead, cacheWrite });
  if (!cost) throw new Error("Invalid AI token counts.");
  return aiDecimalUnits(cost.amount.toFixed(12));
}

/** Exact decimal for PostgreSQL NUMERIC; aggregate before converting for display. */
export function aiCostDecimal(units: bigint): string {
  return `${units / 1_000_000_000_000n}.${(units % 1_000_000_000_000n).toString().padStart(12, "0")}`;
}

export const aiReferenceCost = (pricing: AiModelPricing, input: number, output: number) =>
  Number(aiCostDecimal(aiCostUnits(pricing, input, output)));

export function aiDecimalUnits(value: string): bigint {
  if (!/^\d+(?:\.\d{1,12})?$/.test(value)) throw new Error("Invalid AI cost decimal.");
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole!) * 1_000_000_000_000n + BigInt(fraction.padEnd(12, "0"));
}

export const aiBudgetUnits = (value: number) => BigInt(Math.round(AiPriceSchema.parse(value) * 1_000_000)) * 1_000_000n;
