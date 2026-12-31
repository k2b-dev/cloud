import { resolve } from "node:path";
import { sql } from "@k2b/cloud";
import { createPermissionContext, TIMEZONE_COOKIE } from "@k2b/cloud/server";
import { accounts, serviceAccountCredentials } from "@k2b/cloud/services";
import { createTestBrowserSignIn } from "@k2b/cloud/services/session/session.test-fixture";
import type { BrowserContext } from "playwright";
import spacesApi from "@/api";
import { newShortId } from "@/lib/short-id";
import { migrate } from "@/migrate";
import { testAuthority } from "@/permissions.test-fixture";
import * as items from "@/service/items";
import { uniqueCallerAddress } from "../../../../../../../../../scripts/fixtures/caller-address";
import { type Api, createScreenBrowser, wide } from "../../../../../test/v2-screen-browser";
import { SPACE_DATES, SPACE_NOW, spaceScreenProps } from "./space-screen.fixture";
import { loadSpacesWorkspaceState } from "./workspace-state";

const HOUR = 3_600_000;
/** Midnight in Berlin of the Monday that the tests begin at. */
const MONDAY = Date.parse("2026-10-11T22:00:00.000Z");
export const DAYS = ["2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17", "2026-10-18"];
/** A time of the week from October 12, 2026: its day from 0 for Monday, and its hour. */
export const at = (day: number, hour: number) => new Date(MONDAY + (day * 24 + hour) * HOUR).toISOString();

export const TOAST = ".k2-toast";

/** A Space with a real store behind a real page: what the browser sends reaches the API of Spaces and its database. */
export const createStoredSpaces = () => {
  const screen = createScreenBrowser(resolve(import.meta.dir, "stored-space.browser-harness.tsx"));
  const contexts: BrowserContext[] = [];
  const created = { spaces: [] as string[], users: [] as string[] };

  const createSpace = async () => {
    const [space] = await sql<{ id: string; short_id: string }[]>`
      INSERT INTO spaces.spaces (short_id, name) VALUES (${newShortId()}, 'Planning') RETURNING id, short_id`;
    created.spaces.push(space!.id);
    const [column] = await sql<{ id: string; short_id: string }[]>`
      INSERT INTO spaces.columns (short_id, space_id, name, rank) VALUES (${newShortId()}, ${space!.id}::uuid, 'Open', 1024) RETURNING id, short_id`;
    const add = async (title: string, startsAt: string, hours: number, rrule?: string) => {
      const result = await items.create({
        spaceId: space!.id,
        createdBy: null,
        dateConfig: SPACE_DATES,
        data: {
          columnId: column!.id,
          title,
          startsAt,
          endsAt: new Date(Date.parse(startsAt) + hours * HOUR).toISOString(),
          ...(rrule ? { recurrence: { rrule, dtstart: startsAt, exdate: [] } } : {}),
        },
      });
      if (!result.ok) throw new Error(result.error);
      return result.data.id;
    };

    const people: string[] = [];
    /** Someone who may write in the Space. */
    const person = async () => {
      const [user] = await sql<{ id: string }[]>`
        INSERT INTO auth.users (uid, provider, profile, display_name)
        VALUES (${`calendar-${crypto.randomUUID()}`}, 'local', 'user', 'Robin Example') RETURNING id`;
      created.users.push(user!.id);
      people.push(user!.id);
      const [access] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (user_id, permission) VALUES (${user!.id}::uuid, 'write') RETURNING id`;
      await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space!.id}::uuid, ${access!.id}::uuid)`;
      const loaded = await accounts.users.get({ id: user!.id });
      if (!loaded) throw new Error("Missing fixture user");
      const token = await serviceAccountCredentials.createUserApiToken({
        user: loaded,
        browserSignIn: await createTestBrowserSignIn(loaded.id),
        name: "calendar",
      });
      if (!token.ok) throw new Error(token.error.message);
      const authority = testAuthority({ type: "user", userId: loaded.id });

      /** Asks the API as this person does. Every request comes from an address of its own, because each may ask only so often. */
      const ask = (path: string, init: { method?: string; body?: string | null } = {}) =>
        spacesApi.request(path, {
          method: init.method ?? "GET",
          headers: {
            authorization: `Bearer ${token.data.token}`,
            cookie: `${TIMEZONE_COOKIE}=${encodeURIComponent(SPACE_DATES.timeZone)}`,
            "content-type": "application/json",
            "x-forwarded-for": uniqueCallerAddress(),
          },
          body: init.body ?? undefined,
        });

      const open = async (address = "cv=week&cd=2026-10-15", locale = "en") => {
        const control = {
          /** Holds every change on its way to the server until it resolves. */
          hold: undefined as Promise<void> | undefined,
          /** The next change reaches the server, but its answer is lost. */
          lost: false,
          /** Runs once, after the server has the next change and before the page hears of it. */
          meanwhile: undefined as (() => Promise<unknown>) | undefined,
          /** How many requests wait for their answer. */
          busy: 0,
          /** What the server refused, and the changes that reached it. */
          refused: [] as { path: string; status: number }[],
          writes: [] as { method: string; path: string; body: unknown }[],
        };
        const api: Api = async (url, route) => {
          if (url.pathname === "/api/stored-space") {
            const state = await loadSpacesWorkspaceState({
              request: { authority, permissions: createPermissionContext(authority) },
              authority,
              user: { id: loaded.id, roles: loaded.roles },
              spaceId: space!.id,
              spaceShortId: space!.short_id,
              href: url.searchParams.get("href")!,
              dateConfig: SPACE_DATES,
            });
            if (state.kind !== "ok") throw new Error(`The Space did not open: ${state.kind}`);
            return {
              sidebar: spaceScreenProps("/app/spaces/Space1").sidebar,
              people: [],
              state: { ...state, snapshotAt: SPACE_NOW, snapshotDay: "2026-10-15" },
              dateConfig: SPACE_DATES,
              mailIntegrationAvailable: false,
            };
          }
          if (!url.pathname.startsWith("/api/spaces/") || url.pathname.startsWith("/api/spaces/live")) return undefined;
          const request = route.request();
          const [method, path] = [request.method(), `${url.pathname.slice("/api/spaces".length)}${url.search}`];
          control.busy++;
          try {
            if (method !== "GET") {
              control.writes.push({ method, path, body: request.postDataJSON() });
              await control.hold;
            }
            const response = await ask(path, { method, body: request.postData() });
            if (method !== "GET" && control.meanwhile) {
              const { meanwhile } = control;
              control.meanwhile = undefined;
              await meanwhile();
            }
            if (method !== "GET" && control.lost) {
              control.lost = false;
              return Response.json({ message: "The connection was lost" }, { status: 502 });
            }
            if (!response.ok) control.refused.push({ path, status: response.status });
            return response;
          } finally {
            control.busy--;
          }
        };
        const page = `/app/spaces/${space!.short_id}`;
        const query = address.startsWith("view=") ? address : `view=calendar&${address}`;
        const opened = await screen.open(wide, `${page}?${query}`, { pages: [page], api, now: SPACE_NOW, pageMenu: true, locale });
        contexts.push(opened.context);
        return { ...opened, control };
      };
      return { ask, open };
    };

    /** The rows of the Space: what is left on the server, whatever the calendar shows. */
    const rows = async () =>
      (
        await sql<{ title: string; kind: string }[]>`
          SELECT title, CASE WHEN recurring_event_id IS NOT NULL THEN 'changed' WHEN recurrence_rrule IS NOT NULL THEN 'series' ELSE 'single' END AS kind
          FROM spaces.items WHERE space_id = ${space!.id}::uuid ORDER BY title, kind`
      ).map(({ title, kind }) => `${title}: ${kind}`);
    /** Every event the server has from October to December. */
    const listed = () =>
      items.listCalendar({
        subject: { type: "user", userId: people.at(-1)! },
        spaceId: space!.id,
        from: "2026-09-30T22:00:00.000Z",
        to: "2026-12-31T23:00:00.000Z",
        dateConfig: SPACE_DATES,
      });
    /** The same as "title start". */
    const events = async () => (await listed()).map((event) => `${event.title} ${event.startsAt}`).sort();
    const shortId = async (id: string) =>
      (await sql<{ short_id: string }[]>`SELECT short_id FROM spaces.items WHERE id = ${id}::uuid`)[0]!.short_id;
    /** The same with the length in hours: "start hours". */
    const hours = async () => {
      const found = await listed();
      return found.map(({ startsAt, endsAt }) => `${startsAt} ${(Date.parse(endsAt!) - Date.parse(startsAt!)) / HOUR}`).sort();
    };
    /** The id of the one event of a series that was changed on its own. */
    const changed = async (seriesId: string) =>
      (await sql<{ short_id: string }[]>`SELECT short_id FROM spaces.items WHERE recurring_event_id = ${seriesId}::uuid`)[0]!.short_id;
    /** The id of the entry that was created last. */
    const newest = async () =>
      (
        await sql<{ short_id: string }[]>`
        SELECT short_id FROM spaces.items WHERE space_id = ${space!.id}::uuid ORDER BY created_at DESC LIMIT 1`
      )[0]!.short_id;
    /** Someone takes everything away. */
    const wipe = () => sql`DELETE FROM spaces.items WHERE space_id = ${space!.id}::uuid`;
    return {
      hours,
      changed,
      newest,
      wipe,
      id: space!.id,
      shortId: space!.short_id,
      columnId: column!.short_id,
      add,
      person,
      rows,
      events,
      publicId: shortId,
    };
  };

  const clear = async () => {
    // A page that a failed test left open would ask for its Space after that is gone.
    for (const context of contexts.splice(0)) await context.close();
    for (const id of created.spaces.splice(0)) await sql`DELETE FROM spaces.spaces WHERE id = ${id}::uuid`;
    for (const id of created.users.splice(0)) {
      await sql`DELETE FROM auth.service_account_credentials WHERE service_account_id IN (
        SELECT id FROM auth.service_accounts WHERE delegated_user_id = ${id}::uuid)`;
      await sql`DELETE FROM auth.service_accounts WHERE delegated_user_id = ${id}::uuid`;
      await sql`DELETE FROM auth.access WHERE user_id = ${id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
    }
  };
  const start = async () => {
    await migrate();
    await screen.start();
  };
  return { start, stop: screen.stop, createSpace, clear };
};
