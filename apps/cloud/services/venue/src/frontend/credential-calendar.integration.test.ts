import "./ssr-test-plugin";
import { expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CloudRuntime } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { Hono } from "hono";
import { withAdminOAuth } from "../../../../../../scripts/fixtures/admin-oauth";
import { personalApiKeys } from "../../../../../../scripts/fixtures/personal-api-keys";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";

suiteFor(
  "database",
  "nats",
  "valkey",
)("Venue calendar SSR credential ceiling", () => {
  test(
    "Read API and OAuth pages neither provision nor expose subscription credentials",
    () =>
      withAdminOAuth(
        async ({ userId, sessionHeaders, readHeaders }) => {
          const { stubRailSnapshot } = await import("../../../../../../tests/fixtures/rail-snapshot");
          const layoutSettings = await import("@k2b/cloud/server/middleware/settings");
          const consent = await import("@k2b/cloud/ssr/panel-consent");
          const stops = [
            stubRailSnapshot(),
            spyOn(layoutSettings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
            spyOn(consent, "preloadPanelConsent").mockResolvedValue(undefined),
          ];
          const { default: frontend } = await import("./index");
          const pages = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>()
            .use(async (c, next) => {
              c.set("runtime", { apps: [] });
              await next();
            })
            .route("/", frontend);
          const token = sessionHeaders.cookie?.replace("session_token=", "");
          if (!token) throw new Error("Missing sign-in");
          const keys = await personalApiKeys(userId, token);
          const shortId = testShortId();
          const [venue] = await sql<
            { id: string }[]
          >`INSERT INTO venue.venues(short_id,slug,name) VALUES (${shortId},${crypto.randomUUID()},'Calendar ceiling') RETURNING id`;
          const [grant] = await sql<
            { id: string }[]
          >`INSERT INTO auth.access(user_id,permission) VALUES (${userId}::uuid,'admin') RETURNING id`;
          if (!venue || !grant) throw new Error("Missing fixture");
          await sql`INSERT INTO venue.venue_access(venue_id,access_id) VALUES (${venue.id}::uuid,${grant.id}::uuid)`;
          try {
            for (const existing of [false, true]) {
              await sql`DELETE FROM venue.user_ical_tokens WHERE user_id=${userId}::uuid`;
              if (existing)
                await sql`INSERT INTO venue.user_ical_tokens(user_id,token) VALUES (${userId}::uuid,'private-existing-calendar-token')`;
              const before = await sql`SELECT * FROM venue.user_ical_tokens WHERE user_id=${userId}::uuid`;
              for (const headers of [keys.read, readHeaders]) {
                const response = await pages.request(`/${shortId}/my-shifts?cd=2026-11-25`, { headers });
                expect(response.status).toBe(200);
                const html = await response.text();
                expect(html.includes("calendarUrl")).toBe(true);
                expect(html.includes("private-existing-calendar-token")).toBe(false);
                expect(html.includes(".ics")).toBe(false);
                expect(await sql`SELECT * FROM venue.user_ical_tokens WHERE user_id=${userId}::uuid`).toEqual(before);
              }
            }
            for (const headers of [keys.read, readHeaders]) {
              const settings = await pages.request(`/${shortId}/settings/access`, { headers });
              expect(settings.status).toBe(302);
              expect(settings.headers.get("location")).toBe(`/app/venue/${shortId}/shifts`);
            }
            const written = await pages.request(`/${shortId}/my-shifts?cd=2026-11-25`, { headers: keys.write });
            expect(written.status).toBe(200);
            expect(await written.text()).toContain("private-existing-calendar-token");
          } finally {
            for (const stop of stops) stop.mockRestore();
            await sql`DELETE FROM venue.venues WHERE id=${venue.id}::uuid`;
            await sql`DELETE FROM auth.access WHERE id=${grant.id}::uuid`;
            await sql`DELETE FROM auth.service_accounts WHERE id=${keys.accountId}::uuid`;
          }
        },
        { admin: false },
      ),
    30000,
  );
});
