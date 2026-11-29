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
const { toWorkPage } = await import("./overview-rows");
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
  items?: OverviewWork["items"];
  spaceColor?: string;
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
          // the page sends My work as the rows render it (`toWorkPage`), as the server does
          initialWork: toWorkPage({
            view: extra.initialView ?? "mine",
            nextOffset: null,
            items: extra.items ?? [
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
          }),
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
    expect(textOf(html)).toContain("Sofie · Ship overview in Launch erledigt");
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
    expect(textOf(html)).toContain("Sofie · Completed Ship overview in Launch");
    expect(textOf(html)).toContain("Sofie");
    expect(textOf(html)).toContain("2 hours ago");
    expect(html).not.toContain('data-k2-part="Loading"');
  });

  test("keeps activity errors distinct from an empty feed, above the entries that are still there", () => {
    const html = render("Activity unavailable");
    expect(textOf(html)).toContain("Could not load activity: Activity unavailable");
    expect(html).toContain("Retry");
    expect(html).not.toContain("Space and item changes will appear here.");
    expect(html.indexOf("Activity unavailable")).toBeLessThan(html.indexOf("Completed"));
    expect(html.indexOf("Completed")).toBeGreaterThan(-1);
  });

  test("puts the item's name where the sentence names it, also when the deed says the same word", () => {
    // "Completed “Completed” in Launch": the title is the slot of the message, not the first place its words appear.
    expect(textOf(render(null, "en", { itemTitle: "Completed" }))).toContain("Sofie · Completed Completed in Launch");
    expect(textOf(render(null, "de", { itemTitle: "erledigt" }))).toContain("Sofie · erledigt in Launch erledigt");
  });

  test("keeps the whole sentence when a Space's name contains the sign that marks the title's place", () => {
    // A Space name is free input; with the slot sign in it the sentence would split in three and lose its end.
    expect(textOf(render(null, "en", { activitySpace: "AB" }))).toContain("Sofie · Completed “Ship overview” in AB");
  });

  test("says each thing once: no line about the activity, and one search place on the phone", () => {
    const html = render();
    // The section's title says what it is; a sentence under it that names no deed is left out.
    expect(textOf(html)).not.toContain("Recent changes across your Spaces.");
    // On the phone the shell's bar holds the one search: the head's search is a head search field, which gives way
    // there and which the bar opens; a button would stay beside the bar's own search.
    expect(html).not.toMatch(/<button[^>]*aria-label="Search Spaces"/);
    // (the sidebar's "Find a Space" is a search field too; the head's is the one named "Search Spaces")
    expect([...html.matchAll(/<input[^>]*type="search"[^>]*>/g)].filter(([input]) => input.includes("Search Spaces"))).toHaveLength(1);
  });

  // The sidebar's "Find a Space" stands from the first Space (mockup v6), not only from eight: it filters what the
  // sidebar shows, and "+n more" leads to the search of every Space.
  test("the sidebar holds its search of Spaces, also with two Spaces", () => {
    const html = render();
    expect(html).toMatch(/<input[^>]*(aria-label|placeholder)="Find a Space"/);
  });

  // Approved mockup v6 (frame "home"): the question is "what now", and the list answers it; no figure band above it.
  test("My work has no figure: no stat strip, no spark, no next entry", () => {
    const html = render(null, "en", { day: { at: "2026-08-20T12:00:00.000Z", overdue: 0 } });
    expect(html).not.toContain('data-k2-part="Cells"');
    expect(html).not.toContain('data-k2-part="Spark"');
    expect(textOf(html)).not.toMatch(/Done in 14 days|Next today|Nothing else today/);
  });

  test("the work stands in groups by when, each with its count: Overdue, Today, This week, Later", () => {
    const item = (
      shortId: string,
      title: string,
      when: Partial<OverviewWork["items"][number]>,
      priority: OverviewWork["items"][number]["priority"] = null,
    ) => ({
      shortId,
      spaceShortId: "Space1",
      spaceName: "Launch",
      spaceColor: "#3b82f6",
      title,
      priority,
      startsAt: null,
      endsAt: null,
      deadline: null,
      deadlineAllDay: false,
      canWrite: true,
      ...when,
    });
    // Thursday 20 August 2026, 14:00 in Berlin; the week ends on Sunday 23 August.
    const html = render(null, "en", {
      day: { at: "2026-08-20T12:00:00.000Z", overdue: 2 },
      items: [
        // The server's order is not the order of time: each group reads in time order, an entry without a date last.
        item("Late02", "Send the guest list", {
          deadline: "2026-08-19T08:00:00.000Z",
          status: "Waiting",
          assigned: [
            { id: "00000000-0000-4000-8000-00000000000a", name: "Alex Example", avatarHash: null },
            { id: "00000000-0000-4000-8000-00000000000b", name: "Kim Example", avatarHash: "k1" },
            { id: "00000000-0000-4000-8000-00000000000c", name: "Sam Example", avatarHash: null },
          ],
          assignedCount: 5,
        }),
        item("Late01", "Sign the venue contract", { deadline: "2026-08-17", deadlineAllDay: true }, "urgent"),
        item("Today1", "Weekly planning", { startsAt: "2026-08-20T07:30:00.000Z", endsAt: "2026-08-20T08:00:00.000Z" }),
        item("Today2", "Order name badges", { deadline: "2026-08-20T15:00:00.000Z" }, "medium"),
        item("Week01", "Book rooms for the offsite", { deadline: "2026-08-22", deadlineAllDay: true }, "high"),
        item("Later1", "Prepare the yearly report", { deadline: "2026-09-14", deadlineAllDay: true }),
        item("NoDay1", "Sort the archive", {}),
      ],
    });
    const sections = [...html.matchAll(/<section[^>]*data-k2-part="Section"[^>]*aria-label="([^"]+)"[^>]*>(.*?)<\/section>/gs)];
    const groups = sections.filter(([, label]) => label !== "Activity");
    expect(groups.map(([, label]) => label)).toEqual(["Overdue", "Today", "This week", "Later"]);
    // a row's title is the text its link is labelled by
    const titles = (body: string) =>
      [...new Set([...body.matchAll(/aria-labelledby="([^"]+)"/g)].map((match) => match[1]))].map(
        (id) => new RegExp(`id="${id}"[^>]*>([^<]+)<`).exec(body)?.[1],
      );
    expect(groups.map(([, , body]) => titles(body ?? ""))).toEqual([
      ["Sign the venue contract", "Send the guest list"],
      ["Weekly planning", "Order name badges"],
      ["Book rooms for the offsite"],
      ["Prepare the yearly report", "Sort the archive"],
    ]);
    // Today's head says its date after the count, quietly (#4698 `meta`, mockup v6 "Today 5 Mon 30 Nov"); the others none
    const metaOf = (body: string) => /<\/h3><span[^>]*>[^<]*<\/span><span[^>]*title="([^"]+)"/.exec(body)?.[1] ?? null;
    expect(groups.map(([, , body]) => metaOf(body ?? ""))).toEqual([null, "Thu, Aug 20", null, null]);
    // each group's head names its count after its title
    expect(groups.map(([, , body]) => body?.match(/<\/h3><span[^>]*>([^<]+)</)?.[1])).toEqual(["2", "2", "1", "2"]);
    // "Now" stands in Today between the rows before and after now (#4659 `NowLine`, mockup v6), and only there.
    expect(groups.map(([, , body]) => (body ?? "").split('data-k2-part="NowLine"').length - 1)).toEqual([0, 1, 0, 0]);
    const today = groups[1]?.[2] ?? "";
    expect(today.indexOf("Weekly planning") < today.indexOf('data-k2-part="NowLine"')).toBe(true);
    expect(today.indexOf('data-k2-part="NowLine"') < today.indexOf("Order name badges")).toBe(true);
    // Today's rows carry their time of day; urgency shows only for High and Urgent.
    expect(textOf(groups[1]?.[2] ?? "")).toContain("09:30–10:00");
    // A date-only deadline shows its day only, never a time of its own (such as the day's end, 23:59).
    expect(textOf(groups[2]?.[2] ?? "")).toContain("Sat 22");
    expect(textOf(groups[2]?.[2] ?? "")).not.toMatch(/\d{2}:\d{2}/);
    expect(textOf(groups[0]?.[2] ?? "")).toContain("Mon 17");
    expect(textOf(html)).toContain("Urgent");
    expect(textOf(html)).toContain("High");
    expect(textOf(html)).not.toContain("Medium");
    // Each row leads with its bare kind mark, no tile.
    expect(groups.every(([, , body]) => !(body ?? "").includes('data-k2-part="Mark"'))).toBe(true);
    expect(groups[1]?.[2]).toContain('data-name="calendar-event"');
    // A task leads with nothing (no fake tick before the real one at the end).
    expect(groups.every(([, , body]) => !(body ?? "").includes('data-name="checkbox"'))).toBe(true);
    // The status stands quiet under the title, after the Space; the stack shows the first people and "+n" for the rest the count holds.
    expect(textOf(groups[0]?.[2] ?? "")).toContain("Send the guest listLaunch · Waiting");
    expect(groups[0]?.[2]).toContain('aria-label="Alex Example, Kim Example, Sam Example"');
    expect(textOf(groups[0]?.[2] ?? "")).toContain("+2");
    // a face with a picture shows it; the others show their initials
    expect(groups[0]?.[2]).toContain("/api/accounts/users/00000000-0000-4000-8000-00000000000b/avatar?rev=k1");
  });
});

test("a space colour reaches the overview's style only as a colour", () => {
  for (const spaceColor of ["#3b82f6;position:fixed;inset:0", "red;background:url(https://example.org/x.png)"]) {
    const html = render(null, "en", { spaceColor });
    expect(html).not.toMatch(/position:\s*fixed|url\(/);
    expect(html).toContain("Ship overview");
  }
});
