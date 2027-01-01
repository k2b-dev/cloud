import { CAPABILITY_VIEW_LEVEL, CAPABILITY_VIEW_LEVEL_HEADER } from "../contracts/capability-view-level";
import type { DashboardWidgetSize, WidgetSettings, WidgetStreamLine } from "../contracts/widgets";
import { LOCALE_HEADER } from "../shared/locale";
import { NDJSON_CONTENT_TYPE, readNdjsonLines } from "./ndjson";

export type {
  DashboardWidgetSize,
  WidgetAnswerResponse,
  WidgetResponse,
  WidgetSettingField,
  WidgetSettings,
  WidgetSettingsDeclaration,
  WidgetSettingValue,
  WidgetStreamLine,
  WidgetStreamStatus,
  WidgetViewResponse,
} from "../contracts/widgets";

/** One dashboard entry to ask for: the `requests` of `streamWidgets`, and of a server render's `loadWidgetsWithin`. */
export type WidgetLoadRequest = { id: string; key: string; size?: DashboardWidgetSize; settings?: WidgetSettings };

/** The answer of one widget, exactly the line Core's widget stream sends for it. */
export type WidgetAnswer = Extract<WidgetStreamLine, { type: "widget" }>;

/**
 * Asks Core for dashboard widgets and hands over each one as soon as it answers: `start` names the widgets, one
 * `widget` line follows per widget in the order they finish, then `done`. `keys` (`<appId>/<widgetId>`) limits the
 * request, for example to retry one widget; without it Core asks every declared widget. `sizes` names the size to ask
 * a widget for; a widget without one, or with a size it does not offer, answers in its default size. Aborting `signal`
 * stops every widget Core still waits for. When `requests` is given, POST sends one invocation per entry with its
 * settings, ignoring `keys` and `sizes`; start and widget lines identify entries by id. Rejects when the request fails
 * or the stream breaks off.
 */
export const streamWidgets = async (options: {
  requests?: readonly WidgetLoadRequest[];
  keys?: readonly string[];
  sizes?: Readonly<Record<string, DashboardWidgetSize>>;
  signal: AbortSignal;
  locale: string;
  onLine: (line: WidgetStreamLine) => void;
}): Promise<void> => {
  const query = new URLSearchParams();
  for (const key of options.requests ? [] : (options.keys ?? []))
    query.append("widget", options.sizes?.[key] ? `${key}@${options.sizes[key]}` : key);
  const search = query.toString();
  const response = await fetch(`/api/widgets/v1${search ? `?${search}` : ""}`, {
    ...(options.requests ? { method: "POST", body: JSON.stringify({ widgets: options.requests }) } : {}),
    signal: options.signal,
    headers: {
      accept: NDJSON_CONTENT_TYPE,
      [LOCALE_HEADER]: options.locale,
      [CAPABILITY_VIEW_LEVEL_HEADER]: String(CAPABILITY_VIEW_LEVEL),
      ...(options.requests ? { "content-type": "application/json" } : {}),
    },
  });
  if (!response.ok) throw new Error(`Widgets failed with ${response.status}`);
  await readNdjsonLines(response, options.onLine, "Widgets");
};
