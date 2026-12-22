import type { CostReader, Pricing } from "@k2b/nessi/ai";
import type { AiModelProfile } from "./types";

/** The installation chooses one reference unit. A gateway's reported currency is independent. */
export const modelPricing = (profile: AiModelProfile): Pricing | undefined =>
  profile.pricing ? { currency: profile.priceUnit ?? "EUR", ...profile.pricing } : undefined;

export const readProviderCost: CostReader = (usage) => {
  const price = typeof usage.cost === "object" && usage.cost !== null ? usage.cost : undefined;
  const amount = price && "amount" in price ? price.amount : usage.cost;
  const currency = price && "currency" in price ? price.currency : usage.currency;
  if (
    typeof amount !== "number" ||
    !Number.isFinite(amount) ||
    amount < 0 ||
    typeof currency !== "string" ||
    !/^[A-Za-z][A-Za-z0-9._-]{0,15}$/.test(currency)
  )
    return;
  return { amount, currency };
};
