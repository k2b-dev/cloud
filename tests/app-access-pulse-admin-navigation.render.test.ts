import { afterAll, expect, setSystemTime, test } from "bun:test";
import { renderAdminNavigation } from "./app-access-pulse-admin-navigation.fixture";

setSystemTime(new Date("2026-10-21T12:00:00Z"));
afterAll(() => setSystemTime());

/** The entries of the v2 admin bar in order: name, link, whether it is the open page, and its level. */
const navEntries = (html: string) => {
  const nav = /<nav class="k2-nav"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? "";
  const labels = [...nav.matchAll(/<div class="k2-nav-label">([^<]*)<\/div>/g)].map(([, label]) => label);
  const items = [...nav.matchAll(/<a[^>]*data-k2-part="Nav\.Item"[^>]*>[\s\S]*?<span class="k2-ni-name">([^<]*)<\/span>/g)].map(
    ([whole, name]) => ({
      name,
      href: /href="([^"]*)"/.exec(whole)?.[1] ?? null,
      current: whole.includes('aria-current="page"'),
      level: /data-level="(\d)"/.exec(whole)?.[1] ?? "1",
    }),
  );
  return { labels, items };
};

test("Pulse is one entry under Settings per app with its open section current in both SSR navigation surfaces", async () => {
  for (const [locale, group, store, bases, targets] of [
    ["en", "Settings per app", "Data store", "Bases", "Internal targets"],
    ["de", "Einstellungen je App", "Datenspeicher", "Basen", "Interne Ziele"],
  ] as const) {
    const result = await renderAdminNavigation(locale);
    expect(result.status).toBe(200);
    expect(result.reads).toBe(1);
    // The v2 admin bar; the v1 workspace sidebar stays away.
    expect(result.html).not.toContain("k2b-app-workspace__sidebar");
    const { labels, items } = navEntries(result.html);
    expect(labels).toContain(group);
    expect(labels).not.toContain("Pulse");
    const at = items.findIndex((item) => item.href === "/admin/pulse");
    expect(items.filter((item) => item.href === "/admin/pulse")).toHaveLength(1);
    expect(items.slice(at, at + 4)).toEqual([
      { name: "Pulse", href: "/admin/pulse", current: false, level: "1" },
      { name: store, href: "/admin/pulse?view=store", current: true, level: "2" },
      { name: bases, href: "/admin/pulse?view=bases", current: false, level: "2" },
      { name: targets, href: "/admin/pulse?view=targets", current: false, level: "2" },
    ]);
    expect(items.filter((item) => item.current)).toHaveLength(1);
    // The serialized public WorkspaceNavigation snapshot supplies the phone menu.
    const mobile = /<script type="application\/json" data-cloud-workspace-navigation[^>]*>([^<]*)<\/script>/.exec(result.html)?.[1];
    expect(JSON.parse(mobile ?? "null")).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({
          label: group,
          children: [
            expect.objectContaining({
              label: "Pulse",
              href: "/admin/pulse",
              icon: "ti ti-activity-heartbeat",
              children: expect.arrayContaining([
                { id: "/admin/pulse?view=store", label: store, icon: "ti ti-database", active: true, href: "/admin/pulse?view=store" },
              ]),
            }),
          ],
        }),
      ]),
    });
  }
});

test("the existing admin route still rejects ordinary people and anonymous visitors before data reads", async () => {
  for (const role of ["user", "anonymous"] as const) {
    const result = await renderAdminNavigation("de", role);
    expect(result.status).toBe(role === "user" ? 403 : 302);
    expect(result.reads).toBe(0);
    expect(result.html).not.toContain('href="/admin/pulse"');
    if (role === "anonymous") expect(result.location).toContain("/auth");
  }
});
