import { describe, expect, test } from "bun:test";
import { LocaleProvider } from "@k2b/ui";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { ShareAccessInput } from "../src/activity-contracts";
import type { BaseSummary, BasesResult } from "../src/contracts";
import { testActor, testCall } from "./files-call";

await import("./solid-ssr-preload");

const { default: FilesTrash } = await import("../src/frontend/trash/FilesTrash.island");
const { default: FilesShares } = await import("../src/frontend/shares/FilesShares.island");
const { loadTrash } = await import("../src/frontend/trash/trash-page");
const { loadShares } = await import("../src/frontend/shares/shares-page");
const { leavesWorkspace, v2View } = await import("../src/frontend/urls");
const pages = await import("../src/frontend/v2/files-pages.fixture");
const { bases } = await import("../src/frontend/start/files-start.fixture");

/** The opening tag of the link to `href`, wherever its attributes stand. */
const linkTo = (html: string, href: string) => html.match(/<a\b[^>]*>/g)?.find((tag) => tag.includes(`href="${href}"`)) ?? "";
/** The markup without the hydration marks between its parts. */
const bare = (html: string) => html.replace(/<!--[^>]*-->/g, "");
const de = <P,>(component: (props: P) => unknown, props: P) =>
  bare(
    renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(component as never, props as never);
        },
      }),
    ),
  );
const call = testCall(testActor);
const summary = (result: BasesResult) => async () => result;

describe("the trash and the shares on v2", () => {
  test("only the trash without a folder or file and the shares are v2 pages; the old workspace leaves for them", () => {
    expect(v2View(new URLSearchParams("view=trash"))).toBe("trash");
    expect(v2View(new URLSearchParams("view=trash&base=werkstatt"))).toBe("trash");
    expect(v2View(new URLSearchParams("view=trash&base=werkstatt&path=Projekte"))).toBeNull();
    expect(v2View(new URLSearchParams("view=shares"))).toBe("shares");
    expect(v2View(new URLSearchParams("view=activity"))).toBeNull();
    expect(leavesWorkspace(new URLSearchParams("view=trash&base=werkstatt"))).toBe(true);
    expect(leavesWorkspace(new URLSearchParams("view=shares"))).toBe(true);
    expect(leavesWorkspace(new URLSearchParams("view=activity"))).toBe(false);
  });

  test("the trash shows the storage the address names, else the own one, else the first; each part fails alone", async () => {
    const asked: string[] = [];
    const service = (fail = false) => ({
      bases: summary({ items: bases, issues: [], editor: null }),
      trash: async (_call: unknown, input: { baseId: string }) => {
        asked.push(input.baseId);
        if (fail) throw new Error("unavailable");
        return { base: bases[0]!, entries: pages.trashEntries, next: null };
      },
      activeShareCount: async () => 7,
      quickAccess: async () => [],
    });
    const options = { now: "2026-12-02T15:00:00.000Z", timeZone: "Europe/Berlin" };
    expect((await loadTrash(call, { ...options, baseId: "werkstatt" }, service()))?.base.id).toBe("werkstatt");
    expect((await loadTrash(call, { ...options, baseId: null }, service()))?.base.id).toBe("home");
    // a storage the person does not reach is never asked for: the own one stands in its place
    expect((await loadTrash(call, { ...options, baseId: "elsewhere" }, service()))?.base.id).toBe("home");
    expect(asked).toEqual(["werkstatt", "home", "home"]);
    const failed = await loadTrash(call, { ...options, baseId: "werkstatt" }, service(true));
    expect(failed?.page).toBeNull();
    expect(failed?.shareCount).toBe(7);
    const none = { ...service(), bases: summary({ items: [], issues: [], editor: null }) };
    expect(await loadTrash(call, { ...options, baseId: null }, none)).toBeNull();
  });

  test("the trash says what was deleted, where it was, who deleted it and when, and puts it back in one click", () => {
    const html = de(FilesTrash, pages.trashStates.papierkorb!());
    expect(html).toContain("Papierkorb von Werkstatt");
    expect(html).toContain("6 Einträge · bleiben, bis die Administration leert");
    // where it was: every folder a link to it
    expect(html).toContain('href="/app/filesv2?base=werkstatt&amp;path=Projekte%2FK%C3%BCche+Lindqvist%2FAngebote"');
    expect(html).toContain("Jonas Kern");
    expect(html).toContain("heute, 08:40");
    expect(html).toContain("gestern, 16:02");
    expect(html).toContain('aria-label="Alter Entwurf.pdf wiederherstellen"');
    // a deletion not confirmed yet cannot be restored
    expect(html).toContain("Noch unbestätigt");
    expect(html).not.toContain('aria-label="Materialliste alt.xlsx wiederherstellen"');
    expect(de(FilesTrash, pages.trashStates["papierkorb-leer"]!())).toContain("Der Papierkorb dieser Ablage ist leer.");
  });

  test("the shares load the open link with its accesses of the last 30 days, and the list fails alone", async () => {
    const asked: unknown[] = [];
    const service = (fail = false) => ({
      bases: summary({ items: bases, issues: [], editor: null }),
      listShares: async () => {
        if (fail) throw new Error("unavailable");
        return { items: pages.shareItems, next: null };
      },
      ownShare: async (_call: unknown, id: string) => {
        const found = pages.shareItems.find((item) => item.id === id);
        if (fail || !found) throw new Error("not found");
        return found;
      },
      activeShareCount: async () => 7,
      quickAccess: async () => [],
      shareAccess: async (_call: unknown, input: unknown) => {
        asked.push(input);
        return pages.frontAccess;
      },
      entry: async (_call: unknown, input: { baseId: string; path: string }) => {
        asked.push(input);
        return {
          base: bases[1]!,
          entry: { name: "Ansicht Front Eiche.jpg", path: input.path, directory: false, size: 4_200_000, modified: "2026-12-01T08:00:00Z" },
        };
      },
    });
    const options = { tab: "active" as const, q: "", now: "2026-12-02T15:00:00.000Z", timeZone: "Europe/Berlin" };
    const open = await loadShares(call, { ...options, open: "s2" }, service());
    expect(open?.open?.title).toBe("Front für Kundin");
    // the reader's own schema takes the window: 30 calendar days, today included
    // and its one file as it is now, read with the person's rights in the link's storage
    expect(asked).toEqual([
      { shareId: "s2", from: "2026-11-03", to: "2026-12-02" },
      { baseId: "werkstatt", path: "Projekte/Küche Lindqvist/Ansicht Front Eiche.jpg" },
    ]);
    expect(open?.openEntries.map((entry) => entry.path)).toEqual(["Projekte/Küche Lindqvist/Ansicht Front Eiche.jpg"]);
    expect(ShareAccessInput.safeParse({ ...(asked[0] as object), shareId: crypto.randomUUID() }).success).toBe(true);
    expect((await loadShares(call, { ...options, open: null }, service()))?.access).toBeNull();
    const failed = await loadShares(call, { ...options, open: "s2" }, service(true));
    expect(failed?.page).toBeNull();
    expect(failed?.open).toBeNull();
    expect(failed?.openFailed).toBe(true);
    // a link from a later page of the list opens too, with its reload and its address
    const first = { ...service(), listShares: async () => ({ items: [pages.shareItems[0]!], next: "cursor" }) };
    const later = await loadShares(call, { ...options, open: "s2" }, first);
    expect(later?.open?.title).toBe("Front für Kundin");
    expect(later?.openFailed).toBe(false);
    expect(later?.page?.items).toHaveLength(1);
    // the search says that it only covers what the list holds so far
    expect(de(FilesShares, later!)).toContain("Geladene Links durchsuchen");
    // an address that names no link of this person says so instead of showing nothing
    const gone = await loadShares(call, { ...options, open: "elsewhere" }, first);
    expect(de(FilesShares, gone!)).toContain("Dieser Link ließ sich nicht laden.");
  });

  test("a link ends on a calendar day of the person's zone, and an ended one says how in its details", () => {
    const list = pages.sharesStates.freigaben!();
    const [link] = list.page!.items.filter((item) => item.id === "s4");
    const at = (now: string, expiresAt: string) =>
      de(FilesShares, { ...list, now, page: { items: [{ ...link!, expiresAt }], next: null } });
    // in the morning of its last day it ends today, with the hour; less than 24 hours before the end of tomorrow it does not
    expect(at("2026-12-03T07:00:00Z", "2026-12-03T17:00:00Z")).toContain("heute, 18:00");
    expect(at("2026-12-03T22:30:00Z", "2026-12-04T17:00:00Z")).toContain("morgen");
    // after midnight in Berlin it is the next day already, while UTC still has the day before
    expect(at("2026-12-03T23:30:00Z", "2026-12-04T17:00:00Z")).toContain("heute, 18:00");
    expect(at("2026-12-03T07:00:00Z", "2026-12-05T17:00:00Z")).toContain("in 2 Tagen");
    const revoked = pages.shareItems.find((item) => item.state === "revoked")!;
    const detail = de(FilesShares, { ...list, tab: "ended", open: revoked, access: pages.frontAccess });
    expect(detail).toContain("Status");
    expect(detail).not.toContain("Gültig bis");
    expect(detail).not.toContain("ohne Ende");
  });

  for (const storage of ["none", "other", "retired", "unavailable"] as const) {
    test(`an owner can manage a link without reading its file when storage is ${storage}`, async () => {
      const link = pages.shareItems[1]!;
      const path = link.items[0]!;
      let reads = 0;
      const props = await loadShares(
        call,
        { ...pages.sharesStates.freigaben!(), open: link.id },
        {
          bases: async () => {
            if (storage === "unavailable") throw new Error("offline");
            const items: BaseSummary[] =
              storage === "none" ? [] : storage === "other" ? [bases[0]!] : [{ ...bases[1]!, status: "retired" }];
            return { items, issues: [], editor: null };
          },
          listShares: async () => ({ items: [{ ...link, targets: [{ path, directory: false }] }], next: null }),
          ownShare: async () => link,
          activeShareCount: async () => 1,
          quickAccess: async () => [],
          shareAccess: async () => pages.frontAccess,
          entry: async () => {
            reads++;
            throw new Error("unexpected file read");
          },
        },
      );
      expect(reads).toBe(0);
      expect(props.open?.id).toBe(link.id);
      expect(props.access).toEqual(pages.frontAccess);
      expect(props.shareCount).toBe(1);
      const html = de(FilesShares, props);
      expect(html).toContain("Widerrufen");
      expect(html).toContain("Ansicht Front Eiche.jpg");
      expect(html).not.toContain("file=Projekte");
      expect(html.includes("Erneut versuchen")).toBe(storage === "unavailable");
    });
  }

  for (const [createdByKind, author] of [
    ["agent", "vom Agenten Versand"],
    ["standalone", "vom Dienstkonto Versand"],
  ] as const) {
    test(`the link and its details identify the ${createdByKind} that shared it`, () => {
      const link = { ...pages.shareItems[1]!, createdBy: "Versand", createdByKind };
      const html = de(FilesShares, { ...pages.sharesStates["freigabe-offen"]!(), page: { items: [link], next: null }, open: link });
      expect(html).toContain(`Download-Link · ${author} am 01.12.2026`);
      expect(html.split(author).length).toBeGreaterThan(2);
      expect(html).not.toContain("von dir");
    });
  }

  test("an access count failure keeps the open link and offers a retry", () => {
    const html = de(FilesShares, { ...pages.sharesStates["freigabe-offen"]!(), access: null });
    expect(html).toContain("Die Aufrufe ließen sich nicht laden.");
    expect(html).toContain("Erneut versuchen");
    expect(html).toContain("Widerrufen");
    expect(html).toContain("Ansicht Front Eiche.jpg");
  });

  test("the shares stand under Aktiv and Beendet, those that end soon above them, one open with its facts", () => {
    const html = de(FilesShares, pages.sharesStates.freigaben!());
    expect(html).toMatch(/Aktiv[\s\S]{0,120}7/);
    expect(html).toMatch(/Beendet[\s\S]{0,120}5/);
    expect(html).toContain("2 laufen in 3 Tagen ab");
    expect(html).toContain("Angebot Küche Lindqvist · Unterlagen Steuerberatung");
    expect(html).toContain("4 Einträge");
    expect(html).toContain("ohne Ende");
    // a link with a password carries a lock beside its name, every row its menu
    expect(html).toContain('aria-label="Mit Passwort geschützt"');
    expect(html).toContain('aria-label="Weitere Aktionen für Front für Kundin"');
    // the search keeps only matching links, also from the address
    const found = de(FilesShares, pages.sharesStates["freigaben-suche"]!());
    expect(found).toContain("Angebot Küche Lindqvist");
    expect(found).not.toContain("Fotos für Werkstatt");
    expect(html).not.toContain("Aufmaß für Monteur");
    const ended = de(FilesShares, pages.sharesStates["freigaben-beendet"]!());
    expect(ended).toContain("Aufmaß für Monteur");
    expect(ended).not.toContain("Front für Kundin");
    const open = de(FilesShares, pages.sharesStates["freigabe-offen"]!());
    expect(open).toContain("3 aus 2 Netzen");
    // the content shows its picture and size; the head names kind, maker and day
    expect(open).toContain("/api/filesv2/bases/werkstatt/preview?path=Projekte%2FK%C3%BCche+Lindqvist%2FAnsicht+Front+Eiche.jpg");
    expect(open).toContain("4,2 MB");
    expect(open).toContain("Download-Link · von dir am 01.12.2026");
    expect(open).toContain("Notiz für Besucher");
    expect(open).toContain("Widerrufen");
    expect(open).toContain('href="/app/filesv2?view=shares"');
  });

  test("a shared thing opens as what the data says it is, never by a dot in its name", () => {
    const base = pages.shareItems[1]!;
    const share = {
      ...base,
      id: "s-types",
      items: ["Doku/README", "Fotos/Abnahme.2026", "Alt/ohne Art.txt"],
      // as recorded when the link was made; the third is from before kinds were recorded
      targets: [
        { path: "Doku/README", directory: false },
        { path: "Fotos/Abnahme.2026", directory: true },
      ],
    };
    const html = de(FilesShares, {
      ...pages.sharesStates["freigabe-offen"]!(),
      page: { items: [share], next: null },
      open: share,
      openEntries: [],
    });
    // a file without a dot opens beside its folder, a folder with a dot opens as a folder
    expect(html).toContain('href="/app/filesv2?base=werkstatt&amp;path=Doku&amp;file=Doku%2FREADME"');
    expect(html).toContain('href="/app/filesv2?base=werkstatt&amp;path=Fotos%2FAbnahme.2026"');
    // what no data names gets no link at all
    expect(html).not.toContain("ohne+Art.txt");
    expect(html).toContain("ohne Art.txt");
  });

  test("a thing named like an inherited property of an object is looked up as itself", () => {
    const base = pages.shareItems[1]!;
    const share = { ...base, id: "s-proto", items: ["__proto__", "constructor"], targets: [{ path: "__proto__", directory: false }] };
    const proto = {
      name: "__proto__",
      path: "__proto__",
      directory: false,
      size: 4_200_000,
      modified: "2026-12-01T08:00:00Z",
      revision: "r-proto",
    };
    const html = de(FilesShares, {
      ...pages.sharesStates["freigabe-offen"]!(),
      page: { items: [share], next: null },
      open: share,
      openEntries: [proto],
    });
    // the one read now opens as a file with its size; the other, known to no data, stands without a link
    expect(html).toMatch(/href="\/app\/filesv2\?base=werkstatt[^"]*&amp;file=__proto__"/);
    expect(html).toContain("4,2 MB");
    expect(html).not.toContain("file=constructor");
    expect(html).toContain("constructor");
  });

  test("a first page of links the server could not read waits for the browser instead of claiming a failure", () => {
    const html = de(FilesShares, { ...pages.sharesStates.freigaben!(), page: null });
    expect(html).not.toContain("Deine Freigaben ließen sich nicht laden.");
    const trash = de(FilesTrash, { ...pages.trashStates.papierkorb!(), page: null });
    expect(trash).not.toContain("Der Papierkorb dieser Ablage ließ sich nicht laden.");
  });

  test("the sidebar of both pages names its place current and leads to the trash of every storage", () => {
    const html = de(FilesTrash, pages.trashStates.papierkorb!());
    expect(linkTo(html, "/app/filesv2?view=trash")).toContain('aria-current="page"');
    const shares = de(FilesShares, pages.sharesStates.freigaben!());
    expect(linkTo(shares, "/app/filesv2?view=shares")).toContain('aria-current="page"');
    expect((bases as BaseSummary[]).length).toBeGreaterThan(0);
  });
});
