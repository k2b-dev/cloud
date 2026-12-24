import type { CodeProjectSource } from "@k2b/cloud/contracts";
import type { BaseSchema } from "../../engine/model";
import type { ViewKind } from "../../frontend/v2/views/view-kind";
import type { V2Display } from "../../frontend/v2/views/view-model";
import type { TemplateId, TemplateSummary } from "./summaries";

export type ExampleValue =
  | string
  | number
  | boolean
  | null
  | { record: string }
  | { file: string }
  /** Local time on day 0 (Monday) to 6 of the creation week. */
  | { day: number; time: string }
  | Record<string, string | number | boolean | null>[];
export type TemplateExample = { key: string; table: string; values: Record<string, ExampleValue> };
/** A declaration, not executable SQL. References name earlier example keys, never guessed row IDs. */
export type BaseTemplate = {
  id: TemplateId;
  sign: TemplateSummary["sign"];
  schema: BaseSchema;
  displays: { table: string; value: V2Display }[];
  views: { table: string; name: string; kind: ViewKind; config: { query?: string; columns?: string[] } }[];
  examples: TemplateExample[];
  exampleFiles?: { key: string; name: string; type: string; bytes: Uint8Array }[];
  code?: CodeProjectSource;
};
