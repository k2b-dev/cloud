import { type AuthContext, getDateConfig, getLocale, getTimeZone } from "@k2b/cloud/server";
import { AccountIdentityError } from "@k2b/cloud/services";
import { AdminLayout } from "@k2b/cloud/ssr";
import { FilegateError } from "@k2b/filegate";
import { ssr } from "../config";
import { requestCall } from "../files-call";
import { FilesError, filesService } from "../service";
import { templateService } from "../service/templates";
import type { TemplatePage } from "../template-contracts";
import { adminActivityHref, loadAdminBaseLabels, parseAdminActivityFilters } from "./admin-history";
import { AdminLocationSchema, type AdminSnapshot, adminHref } from "./admin-location";
import { adminMessages } from "./admin-messages";
import FilesAdmin from "./admin-v2/FilesAdmin.island";
import type { MachinesData } from "./admin-v2/Machines";
import { filesAdminMessages } from "./admin-v2/messages";
import { filesAdminNav } from "./admin-v2/nav";
import { activityRequest } from "./history-requests";

export default ssr<AuthContext>(async (c) => {
  const { t: a } = adminMessages.resolve([getLocale(c)]);
  const { t: v } = filesAdminMessages.resolve([getLocale(c)]);
  const query = AdminLocationSchema.safeParse(c.req.query());
  if (!query.success) return ssr.error(c, 400);
  const location = query.data;
  const activityFilters = location.view === "activity" ? parseAdminActivityFilters(new URL(c.req.url).searchParams) : undefined;
  if (activityFilters === null) return ssr.error(c, 400);
  const timeZone = getTimeZone(c);
  const storages = location.view === "directories" || location.view === "archive" || location.view === "machines";
  let initial: AdminSnapshot;
  let templates: TemplatePage = { items: [], next: null };
  let machines: MachinesData | undefined;
  try {
    const result = await filesService.admin(requestCall(c), {
      // The storages answer with the root and the personal directories still to be made (their exception line);
      // the history tab loads its own activity.
      view: storages ? "overview" : location.view === "activity" || location.view === "machines" ? undefined : location.view,
      includeEntries: location.view === "directories" && !location.name && !location.archiveId ? "true" : "false",
      area: location.area,
      kind: location.kind,
      q: location.q,
      status: location.status,
      after: location.view === "directories" && !location.name ? location.after : undefined,
    });
    initial = { source: activityFilters ? adminActivityHref(activityFilters) : adminHref(location), result, archives: null, browse: null };
    // The figures above come from Filegate. When only it is unreachable, storage in the bucket still opens.
    const filegateDown = location.area === "cloud" && result.issue === "unavailable";
    if ((!result.issue || filegateDown) && (location.name || location.archiveId))
      initial.browse = await filesService
        .adminList(requestCall(c), {
          area: location.area,
          kind: location.kind,
          name: location.name,
          archiveId: location.archiveId,
          path: location.path,
          after: location.after,
        })
        .catch((error) => {
          // This storage is on Filegate too: the page keeps saying that it is unreachable.
          if (filegateDown && !(error instanceof FilesError && error.status !== 503)) return null;
          throw error;
        });
    else if ((!result.issue || filegateDown) && location.view === "archive")
      initial.archives = await filesService.archives(requestCall(c), {
        area: location.area,
        q: location.q,
        after: location.after,
      });
    if (location.view === "shares") {
      // each tab pages on its own with `after`
      initial.shares = await filesService.listShares(requestCall(c), { admin: true, after: location.tab ? undefined : location.after });
      initial.uploads = await filesService.adminUploadReservations(requestCall(c), { after: location.tab ? location.after : undefined });
    }
    if (location.view === "machines") {
      const storages = await filesService.machineStorage(requestCall(c), location.after);
      // the open storage's permissions come with the page, so its detail shows them from the first render
      const open = location.open ? storages.items.find((storage) => storage.id === location.open) : undefined;
      const call = { ...requestCall(c), locale: getLocale(c) };
      machines = { storages, grants: open ? await filesService.storageGrants(call, open.id) : undefined };
    }
    if (location.view === "templates")
      templates = await templateService.list(requestCall(c), { q: location.q ?? "", after: location.after }, true);
    if (activityFilters) {
      initial.now = new Date().toISOString();
      initial.activityBases = await filesService
        .adminActivityBases({ ...requestCall(c), locale: getLocale(c), requestAbort: c.req.raw.signal })
        .catch(() => null);
      // The same request as the view's own loader; a failed first page stays failed until an explicit retry.
      initial.activity = await filesService
        .activity({ ...requestCall(c), requestAbort: c.req.raw.signal }, activityRequest(activityFilters, { now: initial.now, timeZone }))
        .then((page) => ({ filters: activityFilters, page }))
        .catch(() => null);
      initial.activityBaseLabels = await loadAdminBaseLabels(
        initial.activity?.page.items ?? [],
        initial.activityBases?.items ?? [],
        activityFilters.baseId,
        (input, signal) => filesService.adminActivityBases({ ...requestCall(c), locale: getLocale(c), requestAbort: signal }, input),
        c.req.raw.signal,
      ).catch(() => null);
    }
  } catch (error) {
    if (error instanceof FilesError || error instanceof AccountIdentityError)
      return ssr.error(c, error.status, { description: error.status === 404 ? a.missingHint : a.connectionHint });
    if (error instanceof FilegateError)
      return ssr.error(c, error.status === 404 ? 404 : 503, { description: error.status === 404 ? a.missingHint : a.connectionHint });
    throw error;
  }
  const nav = filesAdminNav(c, location.view);
  return () => (
    <AdminLayout
      c={c}
      ui="v2"
      title={
        { shares: v.shares, activity: v.activity, templates: v.templates, settings: v.settings }[location.view as "shares"] ?? v.storages
      }
    >
      <FilesAdmin
        nav={nav}
        clock={{ now: new Date().toISOString(), dateConfig: getDateConfig(c) }}
        data={
          activityFilters
            ? {
                view: "activity",
                filters: activityFilters,
                now: initial.now ?? new Date().toISOString(),
                timeZone,
                retentionDays: initial.result.configuration.activityRetentionDays,
                bases: initial.activityBases ?? null,
                baseLabels: initial.activityBaseLabels,
                initial: initial.activity,
              }
            : location.view === "settings"
              ? {
                  view: "settings",
                  configuration: initial.result.configuration,
                  availability: initial.result.availability,
                  root: initial.result.root,
                  issue: initial.result.issue,
                  deletedObjectDays: initial.result.deletedObjectDays,
                }
              : location.view === "templates"
                ? { view: "templates", location, templates }
                : location.view === "shares"
                  ? {
                      view: "shares",
                      location,
                      shares: initial.shares ?? { items: [], next: null },
                      uploads: initial.uploads ?? { items: [], next: null },
                    }
                  : { view: "storages", location, result: initial.result, archives: initial.archives, browse: initial.browse, machines }
        }
      />
    </AdminLayout>
  );
});
