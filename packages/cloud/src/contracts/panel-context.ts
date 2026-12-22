import { z } from "zod";
import { PANEL_OPEN_LIMIT } from "./panel-context-plain";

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

/** A view is an ordered pair at most. A selection of rows is never page context. */
export const PanelOpenSchema = z
  .array(CloudResourceRefSchema)
  .min(1)
  .max(PANEL_OPEN_LIMIT)
  .refine((refs) => refs.length < 2 || refs[0]?.type !== refs[1]?.type || refs[0]?.id !== refs[1]?.id);

export const PanelPageContextSchema = z
  .object({
    v: z.literal(1),
    seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    pageId: z.uuid(),
    app: CapabilityAppIdSchema,
    scope: CloudResourceRefSchema.optional(),
    open: PanelOpenSchema.optional(),
  })
  .strict()
  .refine((value) => !value.open || value.open.every((ref) => ref.type.startsWith(value.app + ".")));
/** The primary detail is first. A ref identifies a resource and conveys no access. */
export type PanelPageContext = z.infer<typeof PanelPageContextSchema>;
export type PanelConsentSnapshot = { provider: string; allowed: boolean | null; revision: number };

// Include JSON keys, the UUID, version, sequence and app, then one place and up to two
// open resources. Only the ID can use six characters per UTF-16 unit (\uXXXX).
export const PANEL_CONTEXT_PARAM_MAX_LENGTH =
  128 +
  36 +
  CAPABILITY_APP_ID_MAX_LENGTH +
  (1 + PANEL_OPEN_LIMIT) * (24 + CAPABILITY_QUALIFIED_ID_MAX_LENGTH + 6 * CLOUD_RESOURCE_ID_MAX_LENGTH);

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
