import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { type OverviewWork, SPACE_ACTIVITY_ACTIONS } from "../overview-contracts";

const root = mkdtempSync(join(tmpdir(), "spaces-overview-render-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: SpacesOverview } = await import("./SpacesOverview.island.tsx");
const { overviewMessages } = await import("./overview-messages");
const { workMessages } = await import("./work-messages");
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
  action?: string;
  fromName?: string;
  removed?: string;
  activitySpace?: string;
  initialView?: "mine" | "today";
  day?: OverviewWork["day"];
  items?: OverviewWork["items"];
  spaceColor?: string;
  nextCursor?: string | null;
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
          }),
          initialActivity: {
            items: [
              {
                id: "1",
                space: { id: "Space1", name: extra.activitySpace ?? "Launch", color: "#3b82f6" },
                item: { id: "Item01", title: extra.itemTitle ?? "Ship overview" },
                actor: { kind: "user", id: "00000000-0000-4000-8000-000000000001", displayName: "Sofie", avatarHash: null },
                action: extra.action ?? "task.completed",
                metadata: { fromName: extra.fromName, removed: extra.removed },
                occurrenceCount: 3,
                createdAt: "2026-08-20T10:00:00.000Z",
                lastOccurredAt: "2026-08-20T10:00:00.000Z",
              },
            ],
            nextCursor: extra.nextCursor ?? null,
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
    expect(workMessages.check()).toEqual([]);
    const html = render(null, "de-CH");
    expect(html).toContain("Für mich");
    expect(html).toContain("Meine Arbeit");
    expect(textOf(html)).toContain("Ship overview erledigt");
    expect(textOf(html)).toContain("Sofie");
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
    // The head: the views as tabs; the search and the main action stand at the top of the sidebar (head rule, 29.11.).
    expect(html).toMatch(/<a[^>]*class="k2-tab "[^>]*aria-current="page"[^>]*href="\/app\/spaces"/);
    expect(html).toContain('aria-label="Search Spaces"');
    expect(html).toContain('aria-label="New task"');
    // Both the work and the timeline open the same item. The actor is metadata, separate from the action.
    expect(html).toContain("Ship overview");
    expect(html.match(/href="\/app\/spaces\/Space1\?item=Item01"/g)).toHaveLength(2);
    const feed = html.split('<aside class="xp-aside"')[1]!.split("</aside>")[0]!;
    expect(feed).toContain("data-timeline");
    expect(feed).toMatch(/<strong>Ship overview<\/strong>/);
    expect(textOf(feed)).toContain("Completed Ship overview");
    expect(textOf(feed).match(/Sofie/g)).toHaveLength(1);
    expect(textOf(feed)).toContain("2 hours ago");
    expect(textOf(feed)).toContain("Launch");
    expect(textOf(feed)).toContain("×3");
    expect(html).not.toContain('data-k2-part="Loading"');
  });

  test("every kind of activity says a sentence with its name in both languages, never its raw key", () => {
    const sentence = (action: string, locale: string) => {
      const html = render(null, locale, { action });
      const feed = html.split('<aside class="xp-aside"')[1]!.split("</aside>")[0]!;
      const name = action.startsWith("space.") ? "Launch" : "Ship overview";
      return {
        named: feed.includes(`<strong>${name}</strong>`),
        raw: textOf(feed).includes(action.replaceAll(".", " ")),
        text: textOf(feed),
      };
    };
    for (const action of SPACE_ACTIVITY_ACTIONS) {
      const [en, de] = [sentence(action, "en"), sentence(action, "de")];
      expect({ action, en: [en.named, en.raw], de: [de.named, de.raw] }).toEqual({ action, en: [true, false], de: [true, false] });
    }
    expect(sentence("attachment.added", "en").text).toContain("Added a file to Ship overview");
    expect(sentence("attachment.added", "de").text).toContain("Datei an Ship overview angehängt");
    // An entry an older version stored: it says that the task changed, not how the server calls it.
    expect(sentence("custom.unknown.action", "de").text).toContain("Ship overview geändert");
    expect(sentence("custom.unknown.action", "de").raw).toBe(false);
  });

  test("a deleted event, the later events of a series and a whole series read differently", () => {
    const sentence = (locale: string, removed?: string) => {
      const html = render(null, locale, { action: "event.deleted", removed });
      return textOf(html.split('<aside class="xp-aside"')[1]!.split("</aside>")[0]!);
    };
    expect(sentence("en")).toContain("Deleted event Ship overview");
    expect(sentence("en", "following")).toContain("Deleted this and the following events of Ship overview");
    expect(sentence("en", "series")).toContain("Deleted the series Ship overview with all its events");
    expect(sentence("de")).toContain("Termin Ship overview gelöscht");
    expect(sentence("de", "following")).toContain("Diesen und die folgenden Termine von Ship overview gelöscht");
    expect(sentence("de", "series")).toContain("Serie Ship overview mit allen Terminen gelöscht");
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
    expect(textOf(render(null, "en", { itemTitle: "Completed" }))).toContain("Completed Completed");
    expect(textOf(render(null, "de", { itemTitle: "erledigt" }))).toContain("erledigt erledigt");
  });

  test("names are never parsed as templates, including a previous holder's name", () => {
    const html = render(null, "en", {
      action: "task.taken_over",
      activitySpace: "A\u{E000}B",
      itemTitle: "Write {from} and {object}",
      fromName: "A$&B",
    });
    // HTMLRewriter returns the source text, including escaped ampersands.
    expect(textOf(html)).toContain("Took over Write {from} and {object} from A$&amp;B");
    expect(textOf(html)).toContain("A\u{E000}B");
    expect(textOf(render(null, "en", { action: "constructor" }))).toContain("Changed Ship overview");
  });

  test("says each thing once: no line about the activity, and one search place on the phone", () => {
    const html = render();
    // The section's title says what it is; a sentence under it that names no deed is left out.
    expect(textOf(html)).not.toContain("Recent changes across your Spaces.");
    // One search place: the sidebar's "Search Spaces" symbol beside New task, which opens the search of Spaces; the head
    // holds none (head rule, 29.11.), and on the phone the shell's bar has the one search.
    expect([...html.matchAll(/aria-label="Search Spaces"/g)]).toHaveLength(1);
    expect([...html.matchAll(/<input[^>]*type="search"[^>]*>/g)]).toHaveLength(0);
  });

  // The sidebar's search of Spaces stands at its top from the first Space (head rule, 29.11.): an entry, not a filter
  // field, and "+n more" leads to the same search of every Space.
  test("the sidebar holds its search of Spaces, also with two Spaces", () => {
    const html = render();
    expect(html).toContain('aria-label="Search Spaces"');
    expect(html).not.toContain("Find a Space");
  });

  // Approved mockup v6 (frame "home"): the question is "what now", and the list answers it; no figure band above it.
  test("My work has no figure: no stat strip, no spark, no next entry", () => {
    const html = render(null, "en", { day: { at: "2026-08-20T12:00:00.000Z", overdue: 0 } });
    expect(html).not.toContain('data-k2-part="Cells"');
    expect(html).not.toContain('data-k2-part="Spark"');
    expect(textOf(html)).not.toMatch(/Done in 14 days|Next today|Nothing else today/);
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
        // For me on the web lists the reader's events among the tasks (`kinds: "work"`)
        row("Event1", "Afternoon call", { startsAt: "2026-08-20T14:00:00.000Z", endsAt: "2026-08-20T14:30:00.000Z" }),
      ],
      day: { at: "2026-08-20T12:00:00.000Z", overdue: 1 },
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
      // the column has a dash; the words stand on the phone's line under the title
      "–Undated thing",
      "No date",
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

  test("shows the holder or release instead of offering a second claim", () => {
    const html = render(null, "en", {
      items: [{ id: "A", by: "Alex" }, { id: "B" }].map((claimed, index) => ({
        shortId: index ? "Item09" : "Item08",
        spaceShortId: "Space1",
        spaceName: "Launch",
        spaceColor: null,
        title: "Claimed work",
        priority: null,
        startsAt: null,
        endsAt: null,
        deadline: null,
        deadlineAllDay: false,
        canWrite: true,
        claimed,
      })),
    });
    expect(html).toContain("Alex is on it");
    expect(html).toContain("Release");
    // Only the unclaimed fixture task offers a claim.
    expect(html.match(/I'm on it/g)).toHaveLength(1);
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
    // the box shows no words, so the page's tip says its label
    expect(html).toMatch(/<button[^>]*class="xp-tick"[^>]*data-k2-tip/);
    expect(html).toContain('aria-label="More actions for “Read-only thing”"');
    const row = html.slice(html.indexOf("Read-only thing"), html.indexOf("</li>", html.indexOf("Read-only thing")));
    expect(row).not.toContain("I'm on it");
  });

  // What a row says beside its title (#4636 reads it in the row's own statement): the status and tags, an event's place;
  // three faces and "+n"; and Overdue counts every late task of the reader, also those a later page holds.
  test("a row names its status and tags or its place, three faces and +n; Overdue counts every late task", () => {
    const html = render(null, "en", {
      day: { at: "2026-08-20T12:00:00.000Z", overdue: 7 },
      items: [
        {
          shortId: "Late02",
          spaceShortId: "Space1",
          spaceName: "Launch",
          spaceColor: "#3b82f6",
          title: "Send the guest list",
          priority: null,
          startsAt: null,
          endsAt: null,
          deadline: "2026-08-19T08:00:00.000Z",
          deadlineAllDay: false,
          canWrite: true,
          status: "Waiting",
          tagNames: ["venue", "catering"],
          assigned: [
            { id: "00000000-0000-4000-8000-00000000000a", name: "Alex Example", avatarHash: null },
            { id: "00000000-0000-4000-8000-00000000000b", name: "Kim Example", avatarHash: "k1" },
            { id: "00000000-0000-4000-8000-00000000000c", name: "Sam Example", avatarHash: null },
          ],
          assignedCount: 5,
        },
        {
          shortId: "Event2",
          spaceShortId: "Space1",
          spaceName: "Launch",
          spaceColor: "#3b82f6",
          title: "Site visit",
          priority: null,
          startsAt: "2026-08-20T15:00:00.000Z",
          endsAt: "2026-08-20T15:30:00.000Z",
          deadline: null,
          deadlineAllDay: false,
          canWrite: true,
          place: "Hall B",
        },
      ],
    });
    const text = textOf(html);
    expect(text).toContain("Waiting · venue, catering");
    expect(text).toContain("until 17:30 · Hall B");
    expect(html).toContain('aria-label="Alex Example, Kim Example, Sam Example and 2 more"');
    expect(text).toContain("+2");
    // a face with a picture shows it; the others show their initials
    expect(html).toContain("/api/accounts/users/00000000-0000-4000-8000-00000000000b/avatar?rev=k1");
    const at = html.indexOf('id="xp-gh-overdue"');
    const head = html.slice(html.lastIndexOf("<h3", at), html.indexOf("</h3>", at) + 5);
    expect(textOf(head)).toBe("Overdue7");
  });
});

// Head rule (maintainer, 29.11.): a head stands only for real value. My work's views are its head; the search and the
// main action leave it for the top of the Spaces sidebar ("New task" beside the name), so the head holds the tabs alone.
// While the sidebar is a drawer, which hides that top, the workspace's head shows a copy of the main action beside the
// drawer's button (`.k2-ws-primary`, #5059); on a wide screen v2.css keeps the copy out of sight, of the keys and of
// assistive technology (packages/ui workspace-drawer).
test("My work's head holds its views alone; New task stands at the top of the Spaces sidebar", () => {
  const html = render();
  // the workspace's head: from its slot to the first pane under it
  const start = html.indexOf('data-slot="head"');
  const head = html.slice(start, html.indexOf('data-k2-part="Pane"', start));
  expect(head.length).toBeGreaterThan(0);
  expect(head).toContain('data-k2-part="Tabs"');
  expect(head).not.toMatch(/type="search"|aria-label="Search Spaces"/);
  // the drawer's copy is the head's only "New task", and it is the one copy
  const copyAt = head.indexOf('<span class="k2-ws-primary">');
  const copy = head.slice(copyAt, head.indexOf("</button></span>", copyAt) + "</button></span>".length);
  expect(copyAt).toBeGreaterThan(-1);
  expect(copy).toContain('aria-label="New task"');
  expect(head.split('class="k2-ws-primary"')).toHaveLength(2);
  expect(head.replace(copy, "")).not.toContain("New task");
  const nav = html.slice(html.indexOf('data-k2-part="Nav"'), html.indexOf("</nav>", html.indexOf('data-k2-part="Nav"')));
  expect(nav).toMatch(/class="k2-nav-primary"[\s\S]*?aria-label="New task"/);
});

// The port's root says it is port markup (`data-port`): UP's rows take its column as their edge, and the layout
// measurement reads it (#4731, #4721).
test("My work's port root carries data-port", () => {
  expect(render()).toMatch(/<div class="xp-mw" data-port(="")?[\s>]/);
});

test("a space colour reaches the overview's style only as a colour", () => {
  for (const spaceColor of ["#3b82f6;position:fixed;inset:0", "red;background:url(https://example.org/x.png)"]) {
    const html = render(null, "en", { spaceColor });
    expect(html).not.toMatch(/position:\s*fixed|url\(/);
    expect(html).toContain("Ship overview");
  }
});

// The frame "home" (coordinator review 29.11.): the Activity column says in its head whose activity it is, "All Spaces"
// (the feed reads every Space the reader may see; no page lists it on its own, so it is a quiet label, not a link), and it
// ends with "Show more" while there is more.
test("My work's activity names its scope in its head and ends with Show more while there is more", () => {
  const html = render(null, "en", { nextCursor: "c1" });
  const start = html.indexOf('class="xp-aside"');
  const aside = html.slice(start, html.indexOf("</aside>", start));
  expect(aside).toMatch(/<h3[^>]*>Activity<span class="xp-scope"[^>]*>All Spaces<\/span><\/h3>/);
  expect(aside).toContain(">Show more<");
  expect(render(null, "de", { nextCursor: "c1" })).toContain(">Alle Spaces<");
});
