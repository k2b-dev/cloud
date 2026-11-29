import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { OverviewWork } from "../overview-contracts";

const root = mkdtempSync(join(tmpdir(), "spaces-overview-render-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: SpacesOverview } = await import("./SpacesOverview.island.tsx");
const { overviewMessages } = await import("./overview-messages");
const { LocaleProvider } = await import("@k2b/ui");

// The rendered text as a parser reads it: text nodes only, without tags or hydration comments.
const textOf = (html: string) => {
  let plain = "";
  new HTMLRewriter()
    .onDocument({
      text(chunk) {
        plain += chunk.text;
      },
    })
    .transform(html);
  return plain;
};

type Extra = {
  itemTitle?: string;
  activitySpace?: string;
  initialView?: "mine" | "today";
  day?: OverviewWork["day"];
  spaceColor?: string;
  items?: OverviewWork["items"];
};
const render = (initialActivityError: string | null = null, locale = "en", extra: Extra = {}) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(SpacesOverview, {
          spaces: [
            {
              id: "Space1",
              name: "Launch",
              color: "#3b82f6",
              openItemCount: 3,
            },
            {
              id: "Space2",
              name: "Archive",
              color: "#10b981",
              openItemCount: 0,
            },
          ],
          initialView: extra.initialView ?? "mine",
          initialPinnedSpaceIds: ["Space1"],
          recentSpaceIds: [],
          unlistedSpaceCount: 0,
          initialWork: {
            view: extra.initialView ?? "mine",
            items: [
              ...(extra.items ?? []),
              {
                shortId: "Item01",
                spaceShortId: "Space1",
                spaceName: "Launch",
                spaceColor: extra.spaceColor ?? "#3b82f6",
                title: "Ship overview",
                priority: "urgent",
                deadline: "2026-08-21T08:00:00.000Z",
                deadlineAllDay: false,
                startsAt: null,
                endsAt: null,
                canWrite: true,
              },
            ],
            counts: { mine: 1, today: 0, upcoming: 0 },
            day: extra.day,
          },
          initialActivity: {
            items: [
              {
                id: "1",
                space: { id: "Space1", name: extra.activitySpace ?? "Launch", color: "#3b82f6" },
                item: { id: "Item01", title: extra.itemTitle ?? "Ship overview" },
                actor: { kind: "user", id: "00000000-0000-4000-8000-000000000001", displayName: "Sofie", avatarHash: null },
                action: "task.completed",
                metadata: {},
                occurrenceCount: 1,
                createdAt: "2026-08-20T10:00:00.000Z",
                lastOccurredAt: "2026-08-20T10:00:00.000Z",
              },
            ],
            nextCursor: null,
          },
          initialActivityError,
          dateConfig: { locale, timeZone: "Europe/Berlin", firstDayOfWeek: 1 },
          now: "2026-08-20T12:00:00.000Z",
        });
      },
    }),
  );

describe("Spaces overview", () => {
  test("keeps the catalog complete and renders regional German locales", () => {
    expect(overviewMessages.check()).toEqual([]);
    const html = render(null, "de-CH");
    expect(html).toContain("Für mich");
    expect(html).toContain("Meine Arbeit");
    // The item's mark and name stand where the quotes were.
    expect(textOf(html)).toContain("Sofie hat Ship overview erledigt");
    expect(textOf(html)).not.toContain("Completed");
  });

  test("renders the Spaces in the sidebar, the views as tabs, and the work and activity as rows", () => {
    const html = render();
    expect(html).toContain("data-k2-workspace");
    // The sidebar: each Space with its open items, pinned or not, and a way to start one.
    expect(html).toContain('href="/app/spaces/Space1"');
    expect(html).toContain('href="/app/spaces/Space2"');
    expect(html).toContain("Unpin Launch");
    expect(html).toContain("Pin Archive");
    expect(html).toContain("New space");
    expect(html).toMatch(/<a[^>]*data-k2-part="Nav.Item"[^>]*aria-current="page"[^>]*href="\/app\/spaces"/);
    // The head: the views as tabs, the search and the main action.
    expect(html).toMatch(/<a[^>]*class="k2-tab "[^>]*aria-current="page"[^>]*href="\/app\/spaces"/);
    expect(html).toContain('aria-label="Search Spaces"');
    expect(html).toContain("New task");
    // The work opens its item; the activity is a sentence: who, the deed, and the item with its mark, linked to it.
    expect(html).toContain("Ship overview");
    expect(html.match(/href="\/app\/spaces\/Space1\?item=Item01"/g)).toHaveLength(2);
    expect(textOf(html)).toContain("Sofie completed Ship overview");
    expect(textOf(html)).toContain("2 hours ago · Launch");
    expect(html).not.toContain('data-k2-part="Loading"');
  });

  test("keeps activity errors distinct from an empty feed, above the entries that are still there", () => {
    const html = render("Activity unavailable");
    expect(textOf(html)).toContain("Could not load activity: Activity unavailable");
    expect(html).toContain("Retry");
    expect(html).not.toContain("Space and item changes will appear here.");
    expect(html.indexOf("Activity unavailable")).toBeLessThan(html.indexOf("completed"));
    expect(html.indexOf("completed")).toBeGreaterThan(-1);
  });

  test("puts the item's name where the sentence names it, also when the deed says the same word", () => {
    // "completed “completed”": the title is the slot of the message, not the first place its words appear.
    expect(textOf(render(null, "en", { itemTitle: "completed" }))).toContain("Sofie completed completed");
    expect(textOf(render(null, "de", { itemTitle: "erledigt" }))).toContain("Sofie hat erledigt erledigt");
  });

  test("keeps the whole sentence when a Space's name contains the sign that marks the title's place", () => {
    // A Space name is free input; with the slot sign in it the sentence would split in three and lose its end.
    const text = textOf(render(null, "en", { activitySpace: "A\u{E000}B" }));
    expect(text).toContain("Sofie completed Ship overview");
    expect(text).toContain("2 hours ago · A\u{E000}B");
  });

  test("says each thing once: no line about the activity, and one search place on the phone", () => {
    const html = render();
    // The section's title says what it is; a sentence under it that names no deed is left out.
    expect(textOf(html)).not.toContain("Recent changes across your Spaces.");
    // On the phone the shell's bar holds the one search; the head's search gives way there.
    const search = html.match(/<button[^>]*aria-label="Search Spaces"[^>]*>/)?.[0];
    expect(search).toBeDefined();
    expect(search).not.toContain("data-keep");
  });

  test("groups the work as a day: overdue first, today as a timeline with the now line, this week, then later", () => {
    const row = (shortId: string, title: string, at: Partial<OverviewWork["items"][number]>) => ({
      shortId,
      spaceShortId: "Space1",
      spaceName: "Launch",
      spaceColor: "#3b82f6",
      title,
      priority: null,
      startsAt: null,
      endsAt: null,
      deadline: null,
      deadlineAllDay: false,
      canWrite: true,
      ...at,
    });
    // Thursday 20 August, 14:00 in Berlin.
    const html = render(null, "en", {
      items: [
        row("Item02", "Later thing", { deadline: "2026-09-10", deadlineAllDay: true }),
        row("Item03", "Undated thing", {}),
        row("Item04", "Late thing", { deadline: "2026-08-18", deadlineAllDay: true }),
        row("Item05", "Noon thing", { deadline: "2026-08-20T10:00:00.000Z" }),
      ],
      day: {
        at: "2026-08-20T12:00:00.000Z",
        agenda: [row("Event1", "Afternoon call", { startsAt: "2026-08-20T14:00:00.000Z", endsAt: "2026-08-20T14:30:00.000Z" })],
        next: null,
        overdue: 1,
        done: Array(14).fill(0),
      },
    });
    const all = textOf(html);
    const text = all.slice(all.indexOf("Overdue"));
    const order = [
      "Overdue",
      "Tue 18",
      "Late thing",
      "2 days late",
      "Today",
      "Thu 20 Aug",
      "12:00",
      "Noon thing",
      "14:00",
      "16:00",
      "Afternoon call",
      "until 16:30",
      "This week",
      "Fri 21",
      "Ship overview",
      "Later",
      "10 Sep",
      "Later thing",
      "No date",
      "Undated thing",
    ];
    const places = order.map((part) => text.indexOf(part));
    expect(places.every((place) => place >= 0)).toBe(true);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    // The now line stands between the past noon task and the afternoon call; the past row goes quiet.
    expect(html).toMatch(
      /class="xp-it xp-past[^"]*"[\s\S]*?Noon thing[\s\S]*?class="xp-now"[^>]*aria-label="Now 14:00"[\s\S]*?Afternoon call/,
    );
    // Only an urgent or high item says its urgency.
    expect(text).toContain("Urgent");
  });

  test("ticks only what the reader may change, and names each deed for assistive technology", () => {
    const html = render(null, "en", {
      items: [
        {
          shortId: "Item09",
          spaceShortId: "Space1",
          spaceName: "Launch",
          spaceColor: "#3b82f6",
          title: "Read-only thing",
          priority: null,
          startsAt: null,
          endsAt: null,
          deadline: "2026-08-21",
          deadlineAllDay: true,
          canWrite: false,
        },
      ],
    });
    expect(html).toMatch(/<button[^>]*class="xp-tick"[^>]*aria-label="Complete “Read-only thing”"[^>]*disabled/);
    expect(html).toContain('aria-label="More actions for “Read-only thing”"');
    const row = html.slice(html.indexOf("Read-only thing"), html.indexOf("</li>", html.indexOf("Read-only thing")));
    expect(row).not.toContain("I'm on it");
  });
});

test("a space colour reaches the overview's style only as a colour", () => {
  for (const spaceColor of ["#3b82f6;position:fixed;inset:0", "red;background:url(https://example.org/x.png)"]) {
    const html = render(null, "en", { spaceColor });
    expect(html).not.toMatch(/position:\s*fixed|url\(/);
    expect(html).toContain("Ship overview");
  }
});
