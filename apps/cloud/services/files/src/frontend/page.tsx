import { type AuthContext, getLocale, getTimeZone, userFromActor } from "@k2b/cloud/server";
import { logger } from "@k2b/cloud/services";
import { Layout } from "@k2b/cloud/ssr";
import { ssr } from "../config";
import type { FolderView, Storage } from "../contracts";
import { callerOf, requireCaller } from "../permissions";
import { entriesService, storagesService } from "../service";
import { liveCursor } from "../service/live";
import Files from "./Files.island";
import { filesMessages } from "./messages";
import { readPlace } from "./place";
import { FIRST_PAGE } from "./requests";

const log = logger("files:page");

/** One folder with the navigation around it. What the address names is read with the rights of the person who asks. */
export default ssr<AuthContext>(async (c) => {
  const caller = callerOf(c);
  const { t } = filesMessages.resolve([getLocale(c)]);
  const user = userFromActor(c.get("actor"));
  if (!user || !requireCaller(caller.authority).ok) return ssr.error(c, 403);
  // Read before everything it belongs to, so a change that happens meanwhile is heard and not missed.
  const cursor = await liveCursor();
  const storages = await storagesService.all(caller).catch((error: unknown) => {
    log.error("The storages of a page could not be read", { error });
    return null;
  });
  const home = storages?.ok ? (storages.data.find((storage) => storage.personal)?.id ?? null) : null;
  const place = readPlace(new URL(c.req.url), home);
  let view: FolderView | null = null;
  let deleted: Storage | null = null;
  // Without the list of storages the address of My files leads nowhere yet: that is a failed read and no missing folder.
  let failed = place === null && !storages?.ok;
  if (place) {
    try {
      const found = await entriesService.view(caller, place.id, { sort: place.sort, direction: place.direction, limit: FIRST_PAGE });
      if (found.ok) view = found.data;
      else {
        failed = found.error.status >= 500;
        // Those who manage a storage still find it after it was deleted, to bring it back.
        const gone = failed ? null : await storagesService.get(caller, place.id);
        if (gone?.ok && gone.data.deletedAt) deleted = gone.data;
      }
    } catch (error) {
      log.error("A folder of a page could not be read", { error });
      failed = true;
    }
  }
  if (failed) c.status(503);
  else if (!view) c.status(404);
  const folder = view?.path.at(-1);
  const title = deleted?.name
    ? deleted.name
    : view
      ? (folder?.name ?? (view.storage.personal ? t.myFiles : (view.storage.name ?? t.app)))
      : failed
        ? t.app
        : t.gone;
  return () => (
    <Layout c={c} title={[{ title }]} headTitle="page" ui="v2" fullWidth fullPage>
      <Files
        place={place}
        view={view}
        deleted={deleted}
        viewer={{ id: user.id, name: user.displayName, avatarHash: user.avatarHash }}
        failed={failed}
        storages={storages?.ok ? storages.data : null}
        cursor={cursor}
        now={new Date().toISOString()}
        timeZone={getTimeZone(c)}
      />
    </Layout>
  );
});
