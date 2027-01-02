import { z } from "zod";
import { PrincipalSchema } from "../contracts/shared";
import { AiPriceSchema } from "./ai-costs";

export const AiBackgroundBudgetSchema = z
  .object({
    enabled: z.boolean(),
    warnAt: AiPriceSchema.nullable(),
    stopAt: AiPriceSchema.positive(),
  })
  .strict()
  .refine((value) => value.warnAt === null || value.warnAt < value.stopAt, "Warning must be below the stop amount.");

type QuotaGrant = { principal: z.output<typeof PrincipalSchema>; displayName?: string; limit: z.output<typeof AiPriceSchema> | null };
/** A limit with only the fields that stay. One from an older version also names the kind or the owner of its account. */
export const quotaGrant = ({ principal, displayName, limit }: QuotaGrant): QuotaGrant => ({
  principal,
  ...(displayName === undefined ? {} : { displayName }),
  limit,
});

export const AiQuotaRuleSchema = z
  .object({
    scope: z.string().min(1).max(128),
    hours: z.number().int().min(1).max(8760),
    anchor: z.iso.datetime(),
    grants: z
      .array(
        z
          .object({
            principal: PrincipalSchema.refine((p) => p.type !== "public", "Chat quotas require an identity."),
            displayName: z.string().max(300).optional(),
            /**
             * Accepted and dropped. A page that is still open, and a file that a `cld` up to version 0.103 exported, send the
             * kind back. No answer has either field: that `cld` and a Core from before read this strict object too.
             */
            serviceAccountKind: z.unknown().optional(),
            serviceAccountOwner: z.unknown().optional(),
            limit: AiPriceSchema.nullable(),
          })
          .strict()
          .transform(quotaGrant),
      )
      .max(1000)
      .refine((grants) => new Set(grants.map((g) => JSON.stringify(g.principal))).size === grants.length, "Duplicate quota principal."),
  })
  .strict();
export const AiQuotaConfigSchema = z
  .object({
    enabled: z.boolean(),
    revision: z.number().int().nonnegative(),
    rules: z.array(AiQuotaRuleSchema).max(256),
    unit: z.string().trim().min(1).max(16).optional(),
    background: AiBackgroundBudgetSchema.optional(),
  })
  .strict()
  .refine((c) => new Set(c.rules.map((r) => r.scope)).size === c.rules.length, "Duplicate quota scope.");
export type AiQuotaConfig = z.infer<typeof AiQuotaConfigSchema>;
export type AiQuotaRule = z.infer<typeof AiQuotaRuleSchema>;
export type AiQuotaBalance = {
  scope: string;
  limit: number | null;
  input: number;
  output: number;
  used: number;
  unknown: number;
  estimated?: number;
  resetsAt: string;
  sources: string[];
  sourceDetails?: { principal: z.infer<typeof PrincipalSchema>; displayName: string }[];
  bypassed: boolean;
};
export type AiQuotaSnapshot = {
  unit?: string;
  enabled: boolean;
  balances: AiQuotaBalance[];
  usage: { model: string; input: number; output: number; unknown: number }[];
};
export type AiQuotaIdentity = { type: "user" | "service_account"; id: string; label: string; lastUsed: string | null };
export const AiQuotaIdentitySchema = z.object({ type: z.enum(["user", "service_account"]), id: z.uuid() });
export const AiQuotaResetSchema = AiQuotaIdentitySchema.extend({ scope: z.string().min(1).max(128), requestId: z.uuid() }).strict();
export const AiQuotaUsersQuerySchema = z
  .object({
    search: z.string().max(200).default(""),
    page: z.coerce.number().int().positive().default(1),
  })
  .strict();

/**
 * One own chat allowance as the browser sees it. It carries no amounts, limits, or unit:
 * `usedPercent` is a whole number from 0 to 100 and reaches 100 only when the allowance is used up.
 * Below 100 the server can still reject a call that the rest of the allowance cannot cover.
 * It is `null` when the allowance is unlimited or its usage cannot be measured right now.
 */
export type AiChatQuotaBalance = {
  scope: string;
  unlimited: boolean;
  usedPercent: number | null;
  resetsAt: string | null;
};
export type AiChatQuotaSnapshot = {
  unlimitedModels?: string[];
  enabled: boolean;
  balances: AiChatQuotaBalance[];
};

export const AiQuotaReportQuerySchema = z.object({
  view: z.enum(["users", "rules"]).default("users"),
  range: z.enum(["24h", "7d", "30d", "90d"]).default("30d"),
  until: z.iso.datetime({ offset: true }).optional(),
  search: z.string().trim().max(200).default(""),
  model: z.string().max(128).default(""),
  status: z.enum(["all", "available", "exhausted", "unknown", "unlimited", "disabled"]).default("all"),
  sort: z.enum(["label", "cost", "lastUsed"]).default("lastUsed"),
  direction: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  identity: z.uuid().optional(),
  identityType: z.enum(["user", "service_account"]).default("user"),
});
export type AiQuotaReportQuery = z.infer<typeof AiQuotaReportQuerySchema>;
export type AiQuotaStatus = Exclude<AiQuotaReportQuery["status"], "all">;
export type AiQuotaReportRow = AiQuotaIdentity & {
  cost: number | null;
  input: number;
  output: number;
  calls: number;
  measured: number;
  estimated: number;
  unknown: number;
  status: AiQuotaStatus;
  scopes: number;
  exhausted: number;
  balances: Pick<AiQuotaBalance, "scope" | "limit" | "used" | "unknown" | "bypassed">[];
};
export type AiQuotaReport = {
  query: AiQuotaReportQuery;
  since: string;
  until: string;
  asOf: string;
  overview: {
    cost: number | null;
    accounts: number;
    input: number;
    output: number;
    calls: number;
    measured: number;
    estimated: number;
    unknown: number;
  };
  timeline: { cost: number | null; at: string; input: number; output: number; calls: number; measured: number; unknown: number }[];
  models: { cost: number | null; model: string; input: number; output: number; calls: number; measured: number; unknown: number }[];
  selected: AiQuotaIdentity | null;
  items: AiQuotaReportRow[];
  total: number;
  page: number;
  perPage: number;
};
export const aiQuotaHref = (query: Partial<AiQuotaReportQuery>) => {
  const params = new URLSearchParams({ sec: "budgets", ...(query.view === "rules" ? {} : { rule: "people" }) });
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== "") params.set(key, String(value));
  return `/admin/ai?${params}`;
};
