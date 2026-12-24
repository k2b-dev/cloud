import { describe, expect, test } from "bun:test";
import { createSignal } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../packages/ui/test/dom";
import {
  MAX_PUBLIC_MENU_ITEMS,
  MAX_PUBLIC_SECTIONS,
  type PublicSection,
  type PublicStatus,
  type Venue,
  type VenueDashboard,
} from "../src/contracts";

const flush = async () => {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
};

const buttonNamed = (root: ParentNode, name: string) => {
  const button = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (entry) => entry.getAttribute("aria-label") === name || entry.textContent?.trim() === name,
  );
  if (!button) throw new Error(`No button named ${name}`);
  return button;
};

const venue: Venue = {
  id: "Cafe01",
  slug: "campus-cafe",
  name: "Campus Café",
  icon: "ti ti-coffee",
  description: null,
  timezone: "Europe/Berlin",
  openMode: "combined",
  signupMode: "both",
  publicEnabled: true,
  feedbackEnabled: true,
  accentColor: "#2563eb",
  logoBase64: null,
  bannerBase64: null,
  permission: "admin",
  createdAt: "2026-09-01T00:00:00.000Z",
  updatedAt: "2026-09-01T00:00:00.000Z",
};

const section = (id: string, title: string, position: number, enabled = true): PublicSection => ({
  id,
  venueId: "Cafe01",
  kind: "notice",
  title,
  content: { text: `${title} text` },
  enabled,
  position,
  createdAt: "2026-09-01T00:00:00.000Z",
  updatedAt: "2026-09-01T00:00:00.000Z",
});

const dashboardWith = (sections: PublicSection[], venueOverrides: Partial<Venue> = {}): VenueDashboard => ({
  venue: { ...venue, ...venueOverrides },
  openingRules: [],
  overrides: [],
  templates: [],
  slots: [],
  otherAssignments: [],
  outlook: { startDate: "2026-09-28", endDate: "2026-10-04", missingPeople: 0, nextGap: null },
  assignments: [],
  myUpcomingShifts: [],
  myShiftCount: 0,
  sections,
  feedback: null,
  feedbackEntries: [],
  feedbackEntriesPage: null,
});

const previewOf = (dashboard: VenueDashboard): PublicStatus => ({
  venue: dashboard.venue,
  open: false,
  spontaneousOpen: false,
  statusLabel: "Closed",
  todayLabel: "Closed today",
  nextOpeningLabel: null,
  activeWindowLabel: null,
  upcomingOpenings: [],
  upcomingExceptions: [],
  now: { date: "2026-08-11", state: "closed", until: null, today: [], tomorrow: [], next: null, exception: null, regular: [] },
  openingRules: [],
  sections: dashboard.sections.filter((entry) => entry.enabled),
});

type Request = { method: string; path: string; body: unknown };
type Responder = (request: Request) => Response | Promise<Response>;

/**
 * Mounts the Public page view for an admin. `respond` answers the view's own requests, except the preview, which
 * mirrors the current workspace data. Reconciling applies `onReconcile` to the workspace data, like a reload; with
 * `heldReloads`, each reload waits until the test calls the function it adds there.
 */
const mountEditor = async (
  dom: DomTestHarness,
  options: {
    sections: PublicSection[];
    venue?: Partial<Venue>;
    respond: Responder;
    onReconcile?: (current: VenueDashboard) => VenueDashboard;
    heldReloads?: Array<() => void>;
  },
) => {
  const requests: Request[] = [];
  const toasts: (string | undefined)[] = [];
  const originalFetch = globalThis.fetch;
  const [dashboard, setDashboard] = createSignal(dashboardWith(options.sections, options.venue));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), "http://localhost");
    const request = { method: init?.method ?? "GET", path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : null };
    if (request.path.endsWith("/public-preview")) return Response.json(previewOf(dashboard()));
    requests.push(request);
    return options.respond(request);
  }) as typeof fetch;
  const { LocaleProvider } = await import("@k2b/ui");
  const { Workspace } = await import("@k2b/ui/v2");
  const { PublicPageEditor } = await import("../src/frontend/_components/venue-workspace/public-page-editor");
  const dispose = render(
    () => (
      <LocaleProvider locale="en">
        <Workspace>
          <PublicPageEditor
            dashboard={dashboard()}
            initialPreview={previewOf(dashboard())}
            initialSectionId={null}
            reconcile={async (message) => {
              toasts.push(message);
              const held = options.heldReloads;
              if (held) await new Promise<void>((resolve) => held.push(resolve));
              setDashboard((current) => options.onReconcile?.(current) ?? current);
              return true;
            }}
          />
        </Workspace>
      </LocaleProvider>
    ),
    dom.root,
  );
  // The v2 editor: the sections are the rows of the list named "Sections"; each row's title is its first line.
  const list = () => dom.root.querySelector<HTMLElement>('[data-k2-part="List"][aria-label="Sections"]')!;
  const rowTitles = () => [...list().querySelectorAll(".k2-row-title")].map((entry) => entry.textContent);
  const previewTitles = () => [] as string[];
  return {
    requests,
    toasts,
    list,
    rowTitles,
    previewTitles,
    dashboard,
    cleanup: () => {
      dispose();
      globalThis.fetch = originalFetch;
    },
  };
};

/** The workspace data after a reorder: the sections in the order the last order request saved. */
const applySavedOrder = (requests: Request[]) => (current: VenueDashboard) => {
  const last = requests.filter((request) => request.path.endsWith("/sections/order")).at(-1);
  const ids = (last?.body as { sectionIds: string[] } | undefined)?.sectionIds;
  if (!ids) return current;
  const byId = new Map(current.sections.map((entry) => [entry.id, entry]));
  return { ...current, sections: ids.map((id, index) => ({ ...byId.get(id)!, position: index + 1 })) };
};

describe("Venue public page editor on v2: reordering", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  test("several fast moves while an order saves are saved one after another, never in parallel, and stay", async () => {
    const dom = createDomTestHarness();
    const held: Array<() => void> = [];
    const requests: Request[] = [];
    const editor = await mountEditor(dom, {
      sections: [section("Open01", "Opening week", 1), section("Menu01", "Lunch menu", 2), section("Note01", "Team day", 3)],
      respond: (request) => {
        requests.push(request);
        return new Promise((resolve) => held.push(() => resolve(Response.json([]))));
      },
      onReconcile: (current) => applySavedOrder(requests)(current),
    });
    try {
      buttonNamed(editor.list(), "Move up: Team day").click();
      await flush();
      // The list moves at once; the first order is on its way.
      expect(editor.rowTitles()).toEqual(["Opening week", "Team day", "Lunch menu"]);
      // Two more moves while it saves: shown at once, not sent yet.
      buttonNamed(editor.list(), "Move up: Team day").click();
      await flush();
      buttonNamed(editor.list(), "Move down: Lunch menu").click();
      await flush();
      expect(editor.rowTitles()).toEqual(["Team day", "Opening week", "Lunch menu"]);
      expect(editor.requests.filter((request) => request.path.endsWith("/sections/order"))).toHaveLength(1);

      held.shift()?.();
      await flush();
      // The moves made meanwhile go out as one order with the latest state, after the first answered.
      expect(editor.requests.filter((request) => request.path.endsWith("/sections/order"))).toHaveLength(2);
      held.shift()?.();
      await flush();
      expect(editor.requests.map((request) => request.body)).toEqual([
        { sectionIds: ["Open01", "Note01", "Menu01"] },
        { sectionIds: ["Note01", "Open01", "Menu01"] },
      ]);
      // After the reload the saved order stays.
      expect(editor.rowTitles()).toEqual(["Team day", "Opening week", "Lunch menu"]);
      expect(held).toHaveLength(0);
    } finally {
      editor.cleanup();
      dom.cleanup();
    }
  });

  test("a move made while the saved order reloads is saved too and never snaps back", async () => {
    const dom = createDomTestHarness();
    const heldReloads: Array<() => void> = [];
    const requests: Request[] = [];
    const editor = await mountEditor(dom, {
      sections: [section("Open01", "Opening week", 1), section("Menu01", "Lunch menu", 2), section("Note01", "Team day", 3)],
      respond: (request) => {
        requests.push(request);
        return Response.json([]);
      },
      onReconcile: (current) => applySavedOrder(requests)(current),
      heldReloads,
    });
    try {
      buttonNamed(editor.list(), "Move up: Team day").click();
      await flush();
      expect(editor.requests).toHaveLength(1);
      expect(heldReloads).toHaveLength(1);
      // The first order is saved and the workspace reloads; a second move lands in that window.
      buttonNamed(editor.list(), "Move down: Opening week").click();
      await flush();
      expect(editor.rowTitles()).toEqual(["Team day", "Opening week", "Lunch menu"]);
      heldReloads.shift()?.();
      await flush();
      // The reload brings the first order only; the list keeps the second move and saves it.
      expect(editor.rowTitles()).toEqual(["Team day", "Opening week", "Lunch menu"]);
      expect(editor.requests.map((request) => request.body)).toEqual([
        { sectionIds: ["Open01", "Note01", "Menu01"] },
        { sectionIds: ["Note01", "Open01", "Menu01"] },
      ]);
      heldReloads.shift()?.();
      await flush();
      expect(editor.rowTitles()).toEqual(["Team day", "Opening week", "Lunch menu"]);
      expect(editor.requests).toHaveLength(2);
      expect(heldReloads).toHaveLength(0);
    } finally {
      editor.cleanup();
      dom.cleanup();
    }
  });

  /** The open menu's entries named `label`, and the whole menu's words (a refusal stands as the heading over its entry). */
  const openSectionMenu = async (dom: DomTestHarness, list: HTMLElement, title: string) => {
    buttonNamed(list, `More actions for “${title}”`).click();
    await flush();
    const menu = dom.document.querySelector<HTMLElement>('[data-k2-part="Menu"]');
    const entry = (label: string) =>
      [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])].find((item) => item.textContent?.includes(label));
    return { text: menu?.textContent ?? "", entry };
  };
  /** Closes an open menu and lets its focus work end while the page's globals still stand, before the harness goes. */
  const closeMenus = async (dom: DomTestHarness) => {
    (dom.document.activeElement ?? dom.document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flush();
    await flush();
  };
  const unavailable = (entry: HTMLElement | undefined) =>
    entry !== undefined && (entry.getAttribute("aria-disabled") === "true" || entry.hasAttribute("data-disabled"));

  test("while the order saves, a section's menu offers neither a copy nor a delete", async () => {
    const dom = createDomTestHarness();
    let finish: () => void = () => {};
    const editor = await mountEditor(dom, {
      sections: [section("Open01", "Opening week", 1), section("Menu01", "Lunch menu", 2)],
      respond: () => new Promise((resolve) => (finish = () => resolve(Response.json([])))),
    });
    try {
      buttonNamed(editor.list(), "Move up: Lunch menu").click();
      await flush();
      const saving = await openSectionMenu(dom, editor.list(), "Opening week");
      expect(unavailable(saving.entry("Duplicate section"))).toBe(true);
      expect(unavailable(saving.entry("Delete section"))).toBe(true);
      saving.entry("Delete section")?.click();
      await flush();
      expect(dom.document.querySelector('[role="dialog"]')).toBeNull();
      await closeMenus(dom);
      await flush();

      finish();
      await flush();
      const saved = await openSectionMenu(dom, editor.list(), "Opening week");
      expect(unavailable(saved.entry("Duplicate section"))).toBe(false);
      expect(unavailable(saved.entry("Delete section"))).toBe(false);
    } finally {
      await closeMenus(dom);
      editor.cleanup();
      dom.cleanup();
    }
  });

  test("a copy the server would refuse is unavailable and says why; any other copy stays available", async () => {
    /** The Duplicate entry in the menu of the section titled `title`: whether it is unavailable, and what the menu says. */
    const duplicateEntry = async (sections: PublicSection[], title: string) => {
      const dom = createDomTestHarness();
      const editor = await mountEditor(dom, { sections, respond: () => Response.json({}) });
      try {
        const menu = await openSectionMenu(dom, editor.list(), title);
        return { disabled: unavailable(menu.entry("Duplicate section")), text: menu.text };
      } finally {
        await closeMenus(dom);
        editor.cleanup();
        dom.cleanup();
      }
    };
    const half = MAX_PUBLIC_MENU_ITEMS / 2 + 1;
    const lunch: PublicSection = {
      ...section("Menu01", "Lunch menu", 1),
      kind: "menu",
      content: { items: Array.from({ length: half }, (_, index) => ({ name: `Dish ${index}` })) },
    };
    const page = [lunch, section("Open01", "Opening week", 2)];

    const menuCopy = await duplicateEntry(page, "Lunch menu");
    expect(menuCopy.disabled).toBe(true);
    expect(menuCopy.text).toContain(`A copy would make ${half * 2} of ${MAX_PUBLIC_MENU_ITEMS} menu items.`);
    // A notice holds no menu items, so its copy fits below the section limit.
    const noticeCopy = await duplicateEntry(page, "Opening week");
    expect(noticeCopy.disabled).toBe(false);
    expect(noticeCopy.text).not.toContain("A copy would make");

    // A menu that still shows an image from another address waits until it is uploaded again; its own images copy.
    const imageMenu = (image: string): PublicSection => ({
      ...section("Menu02", "Cake menu", 1),
      kind: "menu",
      content: { items: [{ name: "Cheesecake", image }] },
    });
    const externalCopy = await duplicateEntry([imageMenu("https://images.example.org/cake.webp")], "Cake menu");
    expect(externalCopy.disabled).toBe(true);
    expect(externalCopy.text).toContain("Upload the external images again first");
    const ownImage = `https://cloud.example.org/public/storage/venue/menu/${venue.id}/${"c".repeat(32)}.webp`;
    expect((await duplicateEntry([imageMenu(ownImage)], "Cake menu")).disabled).toBe(false);

    const full = Array.from({ length: MAX_PUBLIC_SECTIONS }, (_, index) =>
      section(`Note${String(index).padStart(2, "0")}`, `Note ${index}`, index),
    );
    const atLimit = await duplicateEntry(full, "Note 0");
    expect(atLimit.disabled).toBe(true);
    expect(atLimit.text).toContain(`${MAX_PUBLIC_SECTIONS} of ${MAX_PUBLIC_SECTIONS} sections: delete one to add another.`);
  });

  test("the sections count toward the page limit, adding stops at it, and a page over it says what visitors miss", async () => {
    const mount = async (sections: PublicSection[]) => {
      const dom = createDomTestHarness();
      const editor = await mountEditor(dom, { sections, respond: () => Response.json({}) });
      const text = dom.root.textContent ?? "";
      const add = buttonNamed(dom.root, "Add section");
      const notice = dom.root.querySelector('[data-k2-part="Notice"][data-tone="warn"]')?.textContent ?? null;
      editor.cleanup();
      dom.cleanup();
      return { text, addDisabled: add.disabled || add.getAttribute("aria-disabled") === "true", notice };
    };
    const below = await mount([section("Open01", "Opening week", 1), section("Note01", "Team day", 2, false)]);
    expect(below.text).toContain(`2 of ${MAX_PUBLIC_SECTIONS} sections.`);
    expect(below.addDisabled).toBe(false);
    expect(below.notice).toBeNull();

    const full = Array.from({ length: MAX_PUBLIC_SECTIONS }, (_, index) =>
      section(`Note${String(index).padStart(2, "0")}`, `Note ${index}`, index, false),
    );
    const atLimit = await mount(full);
    expect(atLimit.text).toContain(`${MAX_PUBLIC_SECTIONS} of ${MAX_PUBLIC_SECTIONS} sections: delete one to add another.`);
    expect(atLimit.addDisabled).toBe(true);
    // Drafts count toward saving, but visitors miss nothing, so no notice says they do.
    expect(atLimit.notice).toBeNull();

    const items = Array.from({ length: MAX_PUBLIC_MENU_ITEMS + 1 }, (_, index) => ({ name: `Dish ${index}` }));
    const over = await mount([{ ...section("Menu01", "Lunch menu", 1), kind: "menu", content: { items } }]);
    expect(over.notice).toContain(
      `its visible sections are 1 with ${MAX_PUBLIC_MENU_ITEMS + 1} menu items, of at most ${MAX_PUBLIC_SECTIONS} and ${MAX_PUBLIC_MENU_ITEMS}.`,
    );
  });

  test("a failed reorder falls back to the order the server confirmed and says why", async () => {
    const dom = createDomTestHarness();
    const editor = await mountEditor(dom, {
      sections: [section("Open01", "Opening week", 1), section("Menu01", "Lunch menu", 2)],
      respond: () => Response.json({ message: "List every section of the venue exactly once" }, { status: 400 }),
    });
    try {
      buttonNamed(editor.list(), "Move up: Lunch menu").click();
      await flush();
      // Back to the confirmed order; the reason shows as a toast, and the reload announces nothing.
      expect(editor.rowTitles()).toEqual(["Opening week", "Lunch menu"]);
      expect(dom.document.body.textContent).toContain("List every section of the venue exactly once");
      expect(editor.toasts).toEqual([undefined]);
    } finally {
      editor.cleanup();
      dom.cleanup();
    }
  });
});
