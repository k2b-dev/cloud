import type { CapabilityCaller } from "@k2b/cloud/capabilities/server";
import { authorizedId } from "@k2b/cloud/server";
import { Illustration, Placeholder } from "@k2b/ui";
import { createComponent, renderToString } from "solid-js/web";
import { type BookSnapshot, bookNavigationTarget } from "../frontend/[id]/_components/book/book-state";
import { bookMessages } from "../frontend/[id]/_components/book/messages";
import { parseQueryPages, QUERY_PAGES_PARAM } from "../lib/query-blocks";
import type { NotebookPermissions } from "../permissions";
import { mayNamePeople } from "./access";
import { countOpenAnnotations } from "./annotation-count";
import { readBookNote } from "./book";
import * as calloutLooks from "./callout-looks";
import { loadNoteHead } from "./note-head";
import * as notebooks from "./notebooks";
import { holdsPeople } from "./property-people";
import * as tags from "./tags";
import { countNotes } from "./tree-levels";
import * as workspaceEvents from "./workspace-events";

/** A Book refresh uses the same authorization and renderer as the direct page. */
export const loadBookRoute = async ({
  permissions,
  notebookId: requested,
  ...params
}: {
  permissions: NotebookPermissions;
  notebookId: string;
  notebookShortId: string;
  requestId: string;
  userId: string;
  locale: string;
  origin: string;
  href: string;
  bypassAccess?: boolean;
  geoCaller?: CapabilityCaller;
}) => {
  const { context, rule } = permissions;
  const admitted = await context.require(rule, requested, "read");
  if (!admitted.ok) return { kind: "denied" as const };
  const notebookId = authorizedId(admitted.data, rule, "read");
  const permission = await context.level(rule, notebookId);
  const target = bookNavigationTarget(params.href, params.origin, params.notebookShortId);
  if (!target) return { kind: "invalid" as const };
  const route = target.pathname.slice(`/app/notebooks/${params.notebookShortId}/`.length);
  const [kind, rawId] = route.split("/");
  let resource: string;
  try {
    resource = decodeURIComponent(rawId ?? "");
  } catch {
    return { kind: "invalid" as const };
  }
  // Cursor before data: updates during the snapshot are replayed, never lost.
  const cursor = await workspaceEvents.latestCursor({ notebookId });
  const notebook = await notebooks.get({ id: notebookId });
  if (!notebook) return { kind: "not_found" as const };
  const [count, tagList, looks] = await Promise.all([
    countNotes(notebookId),
    tags.listForNotebook({ notebookId }),
    calloutLooks.list({ notebookId, permissions, locale: params.locale }),
  ]);
  const common = {
    href: `${target.pathname}${target.search}${target.hash}`,
    notebookName: notebook.name,
    hasNotes: count > 0,
    tags: tagList,
    canWrite: permission === "write" || permission === "admin",
    cursor,
    calloutLooks: looks.ok ? looks.data : [],
  };
  if (!kind) {
    const t = bookMessages.resolve([params.locale]).t;
    const snapshot: BookSnapshot = {
      ...common,
      title: null,
      selectedNoteId: null,
      locked: false,
      historyIncomplete: false,
      openComments: 0,
      head: null,
      // the state BookReader draws for the same place
      html: renderToString(() =>
        Placeholder({
          variant: "panel",
          illustration: createComponent(Illustration, { name: count > 0 ? "preview" : "welcome" }),
          description: count > 0 ? t.noPageOpen : t.emptyHint,
        }),
      ),
    };
    return { kind: "ok" as const, snapshot };
  }
  if (kind === "notes") {
    const loaded = await readBookNote(admitted.data, rule, {
      ...params,
      noteShortId: resource,
      pages: parseQueryPages(target.searchParams.get(QUERY_PAGES_PARAM)),
    });
    if (!loaded) return { kind: "not_found" as const };
    // the note's comment count; it never keeps the note from opening
    const namesPeople = await mayNamePeople({ notebookId, permissions });
    const [openComments, head] = await Promise.all([
      // Comments show in the read-only editor, which is not open to such a reader (`holdsPeople`).
      namesPeople || !(await holdsPeople(notebookId)) ? countOpenAnnotations(loaded.note.id).catch(() => 0) : 0,
      loadNoteHead({
        requestId: params.requestId,
        note: loaded.note,
        notebookShortId: params.notebookShortId,
        canWrite: common.canWrite,
        namesPeople,
        userId: params.userId,
        bypassAccess: params.bypassAccess ?? false,
        book: loaded.document,
      }),
    ]);
    const snapshot: BookSnapshot = {
      ...common,
      html: loaded.document.html,
      title: loaded.note.title,
      selectedNoteId: loaded.note.shortId,
      locked: !!loaded.note.lockedAt,
      historyIncomplete: loaded.note.historyIncomplete,
      openComments,
      head,
    };
    return { kind: "ok" as const, snapshot };
  }
  return { kind: "invalid" as const };
};
