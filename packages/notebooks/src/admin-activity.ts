import { notebooksService } from "./service";
import type { NotebookAdminView } from "./service/notebooks";

/** The same bounded metadata for the server and each continuation. Only the detail can read history. */
export async function readAdminActivity({
  page,
  search,
  view,
  now,
  timeZone,
}: {
  page: number;
  search?: string;
  view?: NotebookAdminView;
  now: Date;
  timeZone: string;
}) {
  const notebooks = await notebooksService.notebook.admin.list({
    pagination: { page, perPage: 100 },
    filter: { query: search || undefined, view },
    now,
    timeZone,
  });
  // the page's notebooks: their size, their last change and the first who have access, in one statement
  const activity = new Map(
    (await notebooksService.notebook.admin.activity({ notebookIds: notebooks.items.map((notebook) => notebook.id), timeZone, now })).map(
      (item) => [item.notebookId, item],
    ),
  );

  return {
    page: notebooks.page,
    total: notebooks.total,
    hasMore: notebooks.hasNext,
    items: notebooks.items.map((notebook) => ({
      id: notebook.shortId,
      name: notebook.name,
      icon: notebook.icon,
      permissionCount: notebook.permissionCount,
      noteCount: activity.get(notebook.id)?.noteCount ?? 0,
      lastActivityAt: activity.get(notebook.id)?.lastActivityAt ?? null,
      // the changes of the last 30 days come in the same statement as the rest of the row
      changes: (activity.get(notebook.id)?.changesPerDay ?? []).reduce((total, day) => total + day, 0),
      access: activity.get(notebook.id)?.access ?? [],
    })),
  };
}
