import { resolveCapabilityManifestPresentation } from "../../_internal/capabilities";
import type { CapabilityRegistryEntry } from "../../contracts";
import { type CapabilityActionPolicy, type CapabilityAskReason, type CloudResourceView, capabilityActionPolicy } from "../../contracts";
import { logger } from "../../services";
import { type SearchItem, SearchItemSchema } from "./schemas";

const log = logger("search");

type ResultActionInfo = { title: string; target: string; ask: CapabilityAskReason | undefined };

/**
 * What one app's results need to become rows, in the reader's language: its type names ("Message"), its Actions on a
 * result's type with the reason Cloud asks before it runs one for the person, and the types with a reader (a preview).
 */
export type SearchRowContext = {
  appId: string;
  appName: string;
  appIcon: string;
  appAccent?: string;
  typeTitles: ReadonlyMap<string, string>;
  resultActions: ReadonlyMap<string, ResultActionInfo>;
  readableTypes: ReadonlySet<string>;
};

/**
 * Why Cloud asks before it runs an Action a person chose on a search result: its policy's reason; without a policy an
 * irreversible Action cannot be undone and an open-world one reaches others. A form the person sends is consent of its
 * own (#4784); a button is not, so every reason asks.
 */
export const searchActionAsk = (
  policy: CapabilityActionPolicy | undefined,
  action: { destructive: boolean; openWorld: boolean },
): CapabilityAskReason | undefined =>
  policy ? ("ask" in policy ? policy.ask : undefined) : action.destructive ? "cannot_undo" : action.openWorld ? "sends" : undefined;

/** The row context of one app's registry entry, in the reader's language. */
export const searchRowContext = (entry: CapabilityRegistryEntry, locale: string): SearchRowContext => {
  const manifest = resolveCapabilityManifestPresentation(entry.manifest, entry.presentation, locale);
  const typeTitles = new Map<string, string>();
  const readableTypes = new Set<string>();
  for (const type of manifest.types) {
    typeTitles.set(`${entry.appId}.${type.localId}`, type.title);
    if (type.reader) readableTypes.add(`${entry.appId}.${type.localId}`);
  }
  const resultActions = new Map<string, ResultActionInfo>();
  for (const action of manifest.actions)
    if (action.target && !action.stream)
      resultActions.set(`${entry.appId}.${action.localId}`, {
        title: action.title,
        target: `${entry.appId}.${action.target}`,
        ask: searchActionAsk(capabilityActionPolicy(entry.manifest, action.localId), action),
      });
  return {
    appId: entry.appId,
    appName: entry.appName,
    appIcon: entry.appIcon,
    ...(entry.appAccent ? { appAccent: entry.appAccent } : {}),
    typeTitles,
    resultActions,
    readableTypes,
  };
};

/** The result's Actions that its app declares on the result's type; anything else is left out with a warning. */
const resultActions = (context: SearchRowContext, view: CloudResourceView): SearchItem["actions"] => {
  const actions = (view.actions ?? []).flatMap((entry) => {
    const info = context.resultActions.get(`${context.appId}.${entry.action}`);
    if (!info || info.target !== view.ref.type) {
      log.warn("Search result offers an Action its app does not declare on the result's type", {
        appId: context.appId,
        action: entry.action,
      });
      return [];
    }
    return [
      {
        action: entry.action,
        input: entry.input,
        label: entry.label ?? info.title,
        ...(entry.icon ? { icon: entry.icon } : {}),
        ...(entry.primary ? { primary: true as const } : {}),
        ...(info.ask ? { ask: info.ask } : {}),
      },
    ];
  });
  return actions.length ? actions : undefined;
};

/**
 * One app's search view as a row of the search, or `undefined` with a warning when the app answered something it may
 * not: a type it does not declare, a result without an open link, or an invalid row. The row's tag takes precedence
 * over the Query's first tag, so mixed-type lookups keep the correct type filter.
 */
export const searchItemFromView = (context: SearchRowContext, view: CloudResourceView, tag?: string): SearchItem | undefined => {
  if (view.ref.type.startsWith(`${context.appId}.`) && !context.typeTitles.has(view.ref.type)) {
    log.warn("Search capability returned an undeclared provider-owned resource type", { appId: context.appId, type: view.ref.type });
    return undefined;
  }
  const open = view.links.find((link) => link.rel === "open");
  if (!open) {
    log.warn("Search capability returned a resource without an open link", { appId: context.appId, type: view.ref.type });
    return undefined;
  }
  const preview = view.links.find((link) => link.rel === "preview");
  const parsed = SearchItemSchema.safeParse({
    ref: view.ref,
    title: view.title,
    group: view.group,
    href: open.href,
    context: view.context,
    status: view.status,
    location: view.location,
    preview: view.preview,
    icon: view.icon,
    priority: view.priority,
    metadata: view.metadata,
    previewUrl: preview?.href,
    appId: context.appId,
    appName: context.appName,
    appIcon: context.appIcon,
    appAccent: context.appAccent,
    tag: view.tag?.toLowerCase() ?? tag,
    typeName: context.typeTitles.get(view.ref.type),
    actions: resultActions(context, view),
    readable: context.readableTypes.has(view.ref.type),
  });
  if (!parsed.success) {
    log.warn("Search provider returned invalid item", {
      appId: context.appId,
      issues: parsed.error.issues.map((issue) => issue.message),
    });
    return undefined;
  }
  return parsed.data;
};
