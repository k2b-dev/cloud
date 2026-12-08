import { z } from "zod";

export {
  isPanelContextMessage,
  isPanelPageContext,
  PANEL_CONTEXT_PARAM,
  panelProviderNeedsConsent,
  withPanelContext,
} from "./panel-context-plain";

import {
  CAPABILITY_APP_ID_MAX_LENGTH,
  CAPABILITY_QUALIFIED_ID_MAX_LENGTH,
  CapabilityAppIdSchema,
  CLOUD_RESOURCE_ID_MAX_LENGTH,
  CloudResourceRefSchema,
} from "./capabilities";

export const PanelPageContextSchema = z
  .object({
    v: z.literal(1),
    seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    pageId: z.uuid(),
    app: CapabilityAppIdSchema,
    scope: CloudResourceRefSchema.optional(),
  })
  .strict();
/** v1 carries only the current place. Later fields are additive; never infer authority from a ref. */
export type PanelPageContext = z.infer<typeof PanelPageContextSchema>;
export type PanelConsentSnapshot = { provider: string; allowed: boolean | null; revision: number };

// 128 chars cover JSON keys/punctuation, version and a 16-digit safe seq; add UUID (36), app (80),
// ref type (180) and ref id (512).
// Only ref ids allow JSON escapes: each UTF-16 unit can expand to six characters (\uXXXX).
export const PANEL_CONTEXT_PARAM_MAX_LENGTH =
  128 + 36 + CAPABILITY_APP_ID_MAX_LENGTH + CAPABILITY_QUALIFIED_ID_MAX_LENGTH + 6 * CLOUD_RESOURCE_ID_MAX_LENGTH;

export const encodePanelContextParam = (context: PanelPageContext): string => JSON.stringify(PanelPageContextSchema.parse(context));

export function parsePanelContextParam(value: string | null | undefined): PanelPageContext | null {
  if (!value || value.length > PANEL_CONTEXT_PARAM_MAX_LENGTH) return null;
  try {
    const parsed = PanelPageContextSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export const PanelContextMessageSchema = z
  .object({
    type: z.literal("cloud.panel.context"),
    v: z.literal(1),
    context: PanelPageContextSchema.nullable(),
  })
  .strict();
export type PanelContextMessage = z.infer<typeof PanelContextMessageSchema>;
