import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createSignal, type JSX } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import type {
  ActivityBatchContext,
  ActivityChain,
  ActivityEntry,
  ActivityPage,
  ShareAccessCounts,
  ShareAccessPeriod,
} from "../src/activity-contracts";
import type { ShareView } from "../src/contracts";
import type { ActivityVersion, HistoryActions, RestoreOutcome } from "../src/frontend/history-actions";
import type { ActivityFilters, ActivityRequest } from "../src/frontend/history-requests";
import type { ShareAccessRequest } from "../src/frontend/ShareHistory";
import type { ActivityRecovery } from "../src/service/activity-actions";
import { chain, current, entry, env, gone, hidden, page } from "./history-fixtures";

const flush = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const event = '[data-k2-part="Digest.Entry"]';
const placeholders = '[data-k2-part="Loading"] > [aria-hidden="true"]';
const buttonNamed = (root: ParentNode, label: string) =>
  [...root.querySelectorAll<HTMLButtonElement | HTMLAnchorElement>("button, a")].find((element) => element.textContent?.trim() === label);

describe("Files history components", () => {
  if (isServer) {
    test.skip("requires the package DOM runner", () => {});
    return;
  }
  let cleanup = () => {};
  afterEach(() => cleanup());
  // UI modules touch `window` while loading, so every component loads after the DOM exists.
  let dom!: ReturnType<typeof createDomTestHarness>;
  beforeEach(() => {
    dom = createDomTestHarness();
    // The retry button uses Solid's delegated click handler. Each test owns a new document.
    delegateEvents(["click"], dom.document);
    cleanup = () => dom.cleanup();
  });
  const mount = async (view: () => JSX.Element, locale = "de") => {
    const { LocaleProvider } = await import("@k2b/ui");
    const dispose = render(() => <LocaleProvider locale={locale}>{view()}</LocaleProvider>, dom.root);
    cleanup = () => {
      dispose();
      dom.cleanup();
    };
    return dom;
  };

  test.each(["de", "en"])("POSIX item and area history show a localized notice in %s", async (locale) => {
    const { default: ActivityView } = await import("../src/frontend/ActivityView");
    const { default: ItemHistory } = await import("../src/frontend/ItemHistory");
    const { FilesApiError } = await import("../src/frontend/file-preview");
    const { historyMessages } = await import("../src/frontend/history-messages");
    const [item, setItem] = createSignal(false);
    const load = async () => {
      throw new FilesApiError("history_unavailable", "Transport text in another language");
    };
    const dom = await mount(
      () =>
        item() ? (
          <ItemHistory env={env} directory={false} source="posix-item" unavailable load={load} />
        ) : (
          <ActivityView
            env={env}
            filters={{ baseId: "freeipa:groups:10000000-0000-4000-8000-000000000001" }}
            onFiltersChange={() => {}}
            bases={[]}
            people={[]}
            retentionDays={365}
            load={load}
            loadChain={async () => chain()}
          />
        ),
      locale,
    );
    await flush();
    const place = dom.root.querySelector(".k2b-placeholder");
    expect(place?.textContent).toBe(historyMessages(locale).historyLocalOnly);
    expect(place?.querySelector("button")).toBeNull();
    expect(dom.root.textContent).not.toContain("Transport text");
    setItem(true);
    await flush();
    expect(dom.root.textContent).toContain(historyMessages(locale).historyUnavailable);
    expect(buttonNamed(dom.root, historyMessages(locale).retry)).toBeUndefined();
    expect(dom.root.querySelectorAll(event)).toHaveLength(0);
  });

  test.each(["de", "en"])("POSIX-only overview shows one accurate unavailable notice in %s", async (locale) => {
    const { default: ActivityView } = await import("../src/frontend/ActivityView");
    const { FilesApiError } = await import("../src/frontend/file-preview");
    const { historyMessages } = await import("../src/frontend/history-messages");
    const dom = await mount(
      () => (
        <ActivityView
          env={env}
          filters={{}}
          onFiltersChange={() => {}}
          bases={[{ id: "freeipa:users:alice", label: "POSIX" }]}
          people={[]}
          retentionDays={365}
          load={async () => {
            throw new FilesApiError("history_unavailable", "unavailable");
          }}
          loadChain={async () => chain()}
        />
      ),
      locale,
    );
    await flush();
    const places = dom.root.querySelectorAll(".k2b-placeholder");
    expect(places).toHaveLength(1);
    expect(places[0]!.textContent).toBe(historyMessages(locale).historyLocalOnly);
    expect(places[0]!.querySelectorAll('[data-k2-part="Illustration"]')).toHaveLength(1);
    expect(dom.root.textContent).not.toContain(historyMessages(locale).historyOverviewUnavailable);
  });

  test.each(["de", "en"])("mixed-area overview keeps POSIX guidance through loading, data, search and errors in %s", async (locale) => {
    const { default: ActivityView } = await import("../src/frontend/ActivityView");
    const { historyMessages } = await import("../src/frontend/history-messages");
    const pending = deferred<ActivityPage>();
    const [filters, setFilters] = createSignal<ActivityFilters>({});
    const dom = await mount(
      () => (
        <ActivityView
          env={env}
          filters={filters()}
          onFiltersChange={setFilters}
          bases={[
            { id: "cloud:users:alice", label: "Cloud" },
            { id: "freeipa:users:alice", label: "POSIX" },
          ]}
          people={[]}
          retentionDays={365}
          load={() => (filters().q ? Promise.reject(new Error("offline")) : pending.promise)}
          loadChain={async () => chain()}
        />
      ),
      locale,
    );
    const text = historyMessages(locale).historyOverviewUnavailable;
    expect(dom.root.textContent).toContain(text);
    pending.resolve(page([entry({ action: "file.upload" })]));
    await flush();
    expect(dom.root.querySelectorAll(event).length).toBeGreaterThan(0);
    expect(dom.root.textContent).toContain(text);
    setFilters({ q: "missing" });
    await flush();
    expect(dom.root.textContent).toContain(text);
    setFilters({ baseId: "cloud:users:alice" });
    await flush();
    expect(dom.root.textContent).not.toContain(text);
  });

  test("activity version evidence retries, restores the exact saved content, and disappears for a new row", async () => {
    const { HistoryRow } = await import("../src/frontend/history-rows");
    const original = entry({ action: "file.overwrite", after: current("vertrieb/Proof.pdf", { directory: false }) });
    const [value, setValue] = createSignal(original);
    const requests: { signal: AbortSignal; reply: ReturnType<typeof deferred<ActivityVersion | null>> }[] = [];
    let restores = 0;
    let changes = 0;
    const dom = await mount(() => (
      <HistoryRow
        row={{ key: value().id, kind: "single", lead: value(), entries: [value()] }}
        env={env}
        context="activity"
        dated
        variant="list"
        actions={{
          loadVersion: (_entry, signal) => {
            const reply = deferred<ActivityVersion | null>();
            requests.push({ signal, reply });
            return reply.promise;
          },
        }}
        onChanged={() => changes++}
      />
    ));
    await flush();
    expect(requests).toHaveLength(1);
    requests[0]!.reply.reject(new Error("Version list unavailable"));
    await flush();
    expect(dom.root.textContent).toContain("Version list unavailable");
    buttonNamed(dom.root, "Erneut versuchen")!.click();
    await flush();
    requests[1]!.reply.resolve({
      current: 3,
      restorable: 2,
      restore: async () => {
        restores++;
      },
    });
    await flush();
    expect(dom.root.textContent).toContain("Version 3");
    buttonNamed(dom.root, "Version 2 wiederherstellen")!.click();
    await flush();
    expect(restores).toBe(1);
    expect(changes).toBe(1);
    setValue(entry({ action: "item.move", after: current("vertrieb/Elsewhere") }));
    await flush();
    expect(dom.root.textContent).not.toContain("Version 3");
    expect(dom.root.textContent).not.toContain("Version 2 wiederherstellen");
  });

  test("activity keeps the SSR page and requests only older entries, expands a batch to its visible members, and recovers a failed older page", async () => {
    const { default: ActivityView } = await import("../src/frontend/ActivityView");
    const batch = Array.from({ length: 5 }, (_, index) =>
      entry({
        action: "item.move",
        via: "agent",
        batchId: "b1",
        time: "2026-10-14T14:40:00.000Z",
        before: gone(`vertrieb/Kunden/Ordner ${index + 1}`),
        after: current(`vertrieb/Archiv/2025/Ordner ${index + 1}`),
      }),
    );
    const today = entry({
      action: "file.overwrite",
      via: "office",
      actor: { kind: "user", userId: "mia", name: "Mia Schulz" },
      after: current("vertrieb/Proof.pdf", { directory: false }),
    });
    const requests: { request: ActivityRequest; reply: ReturnType<typeof deferred<ActivityPage>> }[] = [];
    const dom = await mount(() => (
      <ActivityView
        env={env}
        filters={{ baseId: "cloud:groups:vertrieb" }}
        onFiltersChange={() => {}}
        bases={[{ id: "cloud:groups:vertrieb", label: "Team Vertrieb" }]}
        people={[]}
        initial={{ filters: { baseId: "cloud:groups:vertrieb" }, page: page([today, ...batch], "cursor-2") }}
        load={(request) => {
          const reply = deferred<ActivityPage>();
          requests.push({ request, reply });
          return reply.promise;
        }}
        loadChain={async () => chain({})}
        retentionDays={365}
      />
    ));
    await flush();
    expect(requests.map(({ request }) => request)).toEqual([{ baseId: "cloud:groups:vertrieb", cursor: "cursor-2" }]);
    const text = () => dom.root.textContent ?? "";
    expect(text()).toContain("Heute");
    // A compact note names the actor alongside the time. A batch uses its own full sentence.
    const proof = () => [...dom.root.querySelectorAll(event)].find((row) => row.textContent?.includes("Proof.pdf"))!;
    expect(proof().textContent).toContain("Proof.pdf überschrieben in Team Vertrieb");
    expect(proof().querySelector("time")?.parentElement?.textContent).toBe("Mia Schulz · 14:12");
    expect(proof().querySelector(".k2-chip")?.textContent).toBe("Office-Editor");
    expect(text()).toContain("Assistant im Auftrag von Lukas Pohl hat 5 Elemente nach Team Vertrieb › Archiv › 2025 verschoben");
    const more = dom.root.querySelector<HTMLButtonElement>(event + " button[aria-expanded]")!;
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(more.closest(event)!.querySelectorAll(event)).toHaveLength(0);
    more.click();
    await flush();
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(more.getAttribute("aria-controls")!)!.querySelectorAll(event)).toHaveLength(5);

    expect(requests).toHaveLength(1);
    requests[0]!.reply.reject(new Error("offline"));
    await flush();
    expect(text()).toContain("Ältere Einträge konnten nicht geladen werden.");
    expect(proof().textContent).toContain("Proof.pdf überschrieben in Team Vertrieb");
    buttonNamed(dom.root, "Erneut versuchen")!.click();
    await flush();
    expect(requests).toHaveLength(2);
    expect(requests[1]!.request).toEqual(requests[0]!.request);
    const older = entry({ action: "item.trash", time: "2026-10-01T08:00:00.000Z", before: gone("vertrieb/Alt.docx") });
    requests.at(-1)!.reply.resolve(page([older]));
    await flush();
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(text()).toContain("Alt.docx in den Papierkorb verschoben");
    expect(text()).not.toContain("Ältere Einträge konnten nicht geladen werden.");
  });

  test("a failed first load keeps the filters and recovers in place; reset clears filters but keeps the search", async () => {
    const { default: ActivityView } = await import("../src/frontend/ActivityView");
    const changes: ActivityFilters[] = [];
    const replies: ReturnType<typeof deferred<ActivityPage>>[] = [];
    const dom = await mount(() => (
      <ActivityView
        env={env}
        filters={{ baseId: "cloud:groups:vertrieb", when: "7" }}
        onFiltersChange={(filters) => changes.push(filters)}
        bases={[{ id: "cloud:groups:vertrieb", label: "Team Vertrieb" }]}
        people={[]}
        load={() => {
          const reply = deferred<ActivityPage>();
          replies.push(reply);
          return reply.promise;
        }}
        loadChain={async () => chain({})}
        retentionDays={365}
      />
    ));
    await flush();
    expect(dom.root.querySelector("[aria-busy='true']")).not.toBeNull();
    replies[0]!.reject(new Error("down"));
    await flush();
    expect(dom.root.textContent).toContain("Aktivität nicht geladen");
    expect(dom.root.querySelectorAll('.k2b-placeholder [data-k2-part="Illustration"]')).toHaveLength(1);
    buttonNamed(dom.root, "erneut versuchen")!.click();
    await flush();
    replies.at(-1)!.resolve(page([]));
    await flush();
    expect(dom.root.textContent).toContain("Keine Einträge für diese Filter");
    expect(dom.root.textContent).toContain("Du kannst die Filter zurücksetzen.");
    expect(dom.root.querySelectorAll('.k2b-placeholder [data-k2-part="Illustration"]')).toHaveLength(1);
    expect(changes).toEqual([]);
    buttonNamed(dom.root, "die Filter zurücksetzen")!.click();
    // Reset leads back to where Activity starts: "Me".
    expect(changes).toEqual([{}]);
  });

  const searchView = async (
    entries: ActivityEntry[],
    options: { actions?: HistoryActions; loadChain?: (entry: ActivityEntry) => Promise<ActivityChain> } = {},
  ) => {
    const { default: ActivityView } = await import("../src/frontend/ActivityView");
    return await mount(() => (
      <ActivityView
        env={env}
        filters={{ q: "Angebote 2025" }}
        onFiltersChange={() => {}}
        bases={[]}
        people={[]}
        initial={{ filters: { q: "Angebote 2025" }, page: page(entries) }}
        load={async () => page(entries)}
        loadChain={(value) => options.loadChain?.(value) ?? Promise.resolve(chain({}))}
        actions={options.actions}
        retentionDays={365}
      />
    ));
  };

  test("a vanished folder moved to a hidden place offers contact, never a destination or a jump", async () => {
    const contacted: unknown[] = [];
    const dom = await searchView([entry({ action: "item.move", before: gone("vertrieb/Kunden/Angebote 2025"), after: hidden })], {
      actions: { onOpen: () => {}, onContact: (person) => contacted.push(person) },
    });
    await flush();
    const text = dom.root.textContent ?? "";
    expect(text).toContain("Liegt jetzt an einem Ort, den du nicht sehen kannst");
    expect(text).toContain("Frag Lukas Pohl oder die Administration danach.");
    expect(buttonNamed(dom.root, "Dorthin springen")).toBeUndefined();
    buttonNamed(dom.root, "Nachricht an Lukas Pohl")!.click();
    expect(contacted).toEqual([{ userId: "lukas", name: "Lukas Pohl" }]);
  });

  test("a moved folder names its current place only after the chain resolves it, and says when that is probable", async () => {
    const opened: unknown[] = [];
    const moved = entry({
      action: "item.move",
      via: "agent",
      before: gone("vertrieb/Kunden/Angebote 2025"),
      after: current("vertrieb/Archiv/2025/Angebote 2025"),
    });
    const replies: ReturnType<typeof deferred<ActivityChain>>[] = [];
    const dom = await searchView([moved], {
      actions: { onOpen: (target) => opened.push(target) },
      loadChain: () => {
        const reply = deferred<ActivityChain>();
        replies.push(reply);
        return reply.promise;
      },
    });
    await flush();
    const text = () => dom.root.textContent ?? "";
    expect(text()).toContain("1 Treffer im Verlauf für „Angebote 2025“, auch frühere Namen und Orte");
    expect(text()).not.toContain("Liegt jetzt in");
    expect(buttonNamed(dom.root, "Dorthin springen")).toBeUndefined();
    replies[0]!.reject(new Error("timeout"));
    await flush();
    expect(text()).toContain("Der aktuelle Ort konnte nicht geprüft werden.");
    buttonNamed(dom.root, "Erneut versuchen")!.click();
    await flush();
    const endpoint = { baseId: "cloud:groups:vertrieb", path: "Archiv/2025/Angebote 2025", itemId: null };
    replies.at(-1)!.resolve(chain({ endpoint, certainty: "probable" }));
    await flush();
    expect(text()).toContain("Liegt vermutlich in Team Vertrieb › Archiv › 2025");
    expect(text()).toContain("Ohne feste Kennung kann Dateien den neuen Ort nicht sicher bestätigen.");
    expect(text()).toContain("Verschoben am 20.10. um 14:12 vom Assistant im Auftrag von Lukas Pohl.");
    buttonNamed(dom.root, "Dorthin springen")!.click();
    expect(opened).toEqual([{ kind: "endpoint", endpoint }]);
  });

  test.each([true, false])("an ancestor-move notice names the opened descendant and its own type (%s)", async (directory) => {
    const { MovedNotice } = await import("../src/frontend/MissingItemView");
    const ancestor = entry({
      action: "item.move",
      before: gone("vertrieb/Kunden", { directory: true }),
      after: current("vertrieb/Archiv/Kunden", { itemId: "ancestor-id" }),
    });
    const name = directory ? "Angebote" : "Proof.pdf";
    const endpoint = { baseId: "cloud:groups:vertrieb", path: `Archiv/Kunden/${name}`, itemId: null };
    const opened: unknown[] = [];
    const view = await mount(
      () => (
        <MovedNotice
          entry={ancestor}
          chain={chain({ endpoint, certainty: "probable" })}
          openedItem={{ name, directory }}
          oldAddress={["Team Vertrieb", "Kunden", name]}
          env={env}
          actions={{ onOpen: (target) => opened.push(target) }}
        />
      ),
      "en",
    );
    expect(view.root.querySelector("h2")?.textContent).toBe(directory ? "This folder has moved" : "This file has moved");
    expect(view.root.querySelector(".filesv2-history-moved__now")?.textContent).toContain(`“${name}” is probably now in`);
    expect(view.root.querySelector(".filesv2-history-moved__now")?.textContent).not.toContain("“Kunden”");
    expect(opened).toEqual([]);
    expect(buttonNamed(view.root, "Move back")).toBeUndefined();
    buttonNamed(view.root, "Go there")!.click();
    expect(opened).toEqual([{ kind: "endpoint", endpoint }]);
  });

  test("an unavailable descendant endpoint exposes neither the ancestor destination nor a jump", async () => {
    const { MovedNotice } = await import("../src/frontend/MissingItemView");
    const view = await mount(
      () => (
        <MovedNotice
          entry={entry({ action: "item.move", before: gone("old/Ancestor"), after: hidden })}
          chain={chain({})}
          openedItem={{ name: "Proof.pdf", directory: false }}
          oldAddress={["Team Vertrieb", "Ancestor", "Proof.pdf"]}
          env={env}
          actions={{
            onOpen: () => {
              throw new Error("No endpoint may open");
            },
          }}
        />
      ),
      "en",
    );
    expect(view.root.querySelector("h2")?.textContent).toBe("This file has moved");
    expect(view.root.querySelector(".filesv2-history-moved__now")?.textContent).toBe("The current place could not be checked.");
    expect(buttonNamed(view.root, "Go there")).toBeUndefined();
  });

  test("restoring from the trash asks for a new name on a conflict, from the hit and from another match's row", async () => {
    const calls: [string, string | undefined][] = [];
    const trashed = entry({ action: "item.trash", before: gone("vertrieb/Kunden/Angebote 2025") });
    const sheet = entry({ action: "item.trash", before: gone("vertrieb/Kunden/Angebote_2025_Übersicht.xlsx") });
    const dom = await searchView([trashed, sheet], {
      actions: {
        onRestoreTrash: async (value, options): Promise<RestoreOutcome> => {
          calls.push([value.id, options?.name]);
          return options ? { status: "restored" } : { status: "name_conflict" };
        },
      },
    });
    await flush();
    expect(dom.root.textContent).toContain("Liegt im Papierkorb von Team Vertrieb");
    expect(dom.root.textContent).toContain("Es kommt zurück nach Team Vertrieb › Kunden.");
    expect(dom.root.textContent).toContain("Angebote_2025_Übersicht.xlsx liegt im Papierkorb");
    const answer = async (name: string, expected: string) => {
      const dialog = dom.document.querySelector("dialog")!;
      expect(dialog.textContent).toContain("Name schon vergeben");
      const input = dialog.querySelector<HTMLInputElement>('input[maxlength="255"]')!;
      expect(input.value).toBe(expected);
      input.value = name;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await flush();
    };
    const restoreButtons = () =>
      [...dom.root.querySelectorAll("button")].filter((button) => button.textContent?.trim() === "Wiederherstellen");
    restoreButtons()[0]!.click();
    await flush();
    await answer("Angebote 2025 alt", "Angebote 2025 (wiederhergestellt)");
    restoreButtons()[1]!.click();
    await flush();
    await answer("Übersicht alt.xlsx", "Angebote_2025_Übersicht.xlsx (wiederhergestellt)");
    expect(calls).toEqual([
      [trashed.id, undefined],
      [trashed.id, "Angebote 2025 alt"],
      [sheet.id, undefined],
      [sheet.id, "Übersicht alt.xlsx"],
    ]);
  });

  test("an unclear move says it is unclear and rechecks instead of jumping", async () => {
    let rechecked = 0;
    const unclear = entry({
      action: "item.move",
      state: "unclear",
      before: gone("vertrieb/Kunden/Angebote 2025"),
      after: current("vertrieb/Archiv/2025/Angebote 2025"),
    });
    const dom = await searchView([unclear], { actions: { onOpen: () => {}, onRecheck: async () => void rechecked++ } });
    await flush();
    expect(dom.root.textContent).toContain("Ausgang unklar");
    expect(dom.root.textContent).toContain("Ob das Verschieben fertig wurde, ist noch unklar.");
    expect(buttonNamed(dom.root, "Dorthin springen")).toBeUndefined();
    buttonNamed(dom.root, "Jetzt prüfen")!.click();
    await flush();
    expect(rechecked).toBe(1);
  });

  test("item history shows four rows, counts only a complete history, and recovers a failed load in place", async () => {
    const { default: ItemHistory } = await import("../src/frontend/ItemHistory");
    const file = current("vertrieb/Proof.pdf", { directory: false });
    const items = [
      entry({ action: "file.overwrite", via: "office", time: "2026-10-20T06:52:00.000Z", after: file }),
      ...[20, 18, 16, 14].map((minute) =>
        entry({
          action: "file.edit",
          via: "office",
          actor: { kind: "user", userId: "tom", name: "Tom Albers" },
          time: `2026-10-19T15:${minute}:00.000Z`,
          after: file,
        }),
      ),
      entry({ action: "item.rename", time: "2026-10-15T09:03:00.000Z", before: gone("vertrieb/Proof_v1.pdf"), after: file }),
      entry({
        action: "file.upload",
        actor: { kind: "visitor", userId: null, name: null },
        via: "link",
        time: "2026-10-13T08:30:00.000Z",
        after: file,
      }),
      entry({ action: "file.create", time: "2026-10-12T08:30:00.000Z", after: file }),
      entry({
        action: "item.copy",
        time: "2026-10-11T08:30:00.000Z",
        before: file,
        after: current("vertrieb/Kopie.pdf", { directory: false }),
      }),
    ];
    const replies: ReturnType<typeof deferred<ActivityPage>>[] = [];
    const dom = await mount(() => (
      <ItemHistory
        env={env}
        directory={false}
        source="proof"
        activityHref="/app/filesv2/activity?item=proof"
        load={() => {
          const reply = deferred<ActivityPage>();
          replies.push(reply);
          return reply.promise;
        }}
      />
    ));
    await flush();
    expect(dom.root.querySelectorAll(placeholders)).toHaveLength(4);
    replies[0]!.reject(new Error("down"));
    await flush();
    expect(dom.root.textContent).toContain("Verlauf nicht geladen.");
    buttonNamed(dom.root, "Erneut versuchen")!.click();
    await flush();
    replies.at(-1)!.resolve(page(items));
    await flush();
    const rows = () => dom.root.querySelectorAll(event);
    expect(rows()).toHaveLength(4);
    expect(dom.root.textContent).toContain("Tom Albers hat die Datei im Editor bearbeitet");
    expect(dom.root.textContent).toContain("4-mal gespeichert");
    expect(dom.root.textContent).toContain("Lukas Pohl hat Proof_v1.pdf in Proof.pdf umbenannt");
    expect(dom.root.textContent).toContain("Besucher eines Upload-Links hat die Datei hochgeladen");
    expect(buttonNamed(dom.root, "Alles in Aktivität")?.getAttribute("href")).toBe("/app/filesv2/activity?item=proof");
    buttonNamed(dom.root, "2 ältere anzeigen")!.click();
    await flush();
    expect(rows()).toHaveLength(6);
  });

  test("link facts show counts and shortened networks, page further networks, and keep a failed revoke visible", async () => {
    const { default: ShareHistory, createShareAccess } = await import("../src/frontend/ShareHistory");
    const share = {
      id: "11111111-1111-4111-8111-111111111111",
      kind: "download",
      title: "Druckdaten für Hoffmann",
      state: "active",
      expiresAt: "2026-10-31T22:00:00.000Z",
    } as ShareView;
    const network = (address: string, pages: number) => ({
      network: address,
      pages,
      downloads: 0,
      passwordFailed: 0,
      firstSeen: "2026-10-18T10:00:00.000Z",
      lastSeen: "2026-10-19T10:00:00.000Z",
    });
    const first: ShareAccessCounts = {
      from: "2026-09-21",
      to: "2026-10-20",
      timeline: { items: [], next: null },
      pageNetworks: null,
      pages: 214,
      downloads: 61,
      passwordFailed: 0,
      networks: {
        known: 5,
        overflow: false,
        incomplete: false,
        rolledUp: false,
        next: "198.51.100.0/24",
        items: [network("2001:db8:4f2::/48", 9), network("192.0.2.0/24", 3), network("198.18.0.0/24", 1), network("198.51.100.0/24", 22)],
      },
    };
    const retryPage = deferred<ShareAccessCounts>();
    const requests: ShareAccessRequest[] = [];
    const period = { from: "2026-09-21", to: "2026-10-20" };
    const load = async (request: ShareAccessRequest) => {
      requests.push(request);
      if (requests.length === 1) throw new Error("Offline");
      return retryPage.promise;
    };
    const last = { ...first, networks: { ...first.networks, next: null, items: [network("203.0.113.0/24", 148)] } };
    const dom = await mount(() => {
      const links = createShareAccess({
        shares: () => [{ share, creatorName: "Mia Schulz" }],
        period: () => period,
        initial: { [share.id]: first },
        load,
      });
      return (
        <ShareHistory
          env={env}
          shares={links()}
          period={period}
          onRevoke={async () => {
            throw new Error("Der Link konnte nicht widerrufen werden.");
          }}
        />
      );
    });
    await flush();
    const text = () => dom.root.textContent ?? "";
    expect(requests).toEqual([]);
    expect(text()).toContain("von Mia Schulz · gültig bis 31.10.");
    expect(text()).toContain("214");
    expect(text()).toContain("Downloads freigegeben");
    expect(text()).toContain("Letzte 30 Tage. Netze sind gekürzt und keine Personen.");
    expect(text()).toContain("2001:db8:4f2::");
    expect(text()).toContain("192.0.2.x");
    expect(text()).not.toContain("/24");
    expect(dom.root.querySelectorAll('.filesv2-share-facts__networks [role="listitem"] code')).toHaveLength(3);
    buttonNamed(dom.root, "2 weitere Netze")!.click();
    await flush();
    expect(dom.root.querySelectorAll('.filesv2-share-facts__networks [role="listitem"] code')).toHaveLength(4);
    const retry = buttonNamed(dom.root, "Erneut versuchen")!;
    const alert = dom.root.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    retry.click();
    await flush();
    expect(dom.root.querySelector('.filesv2-share-facts__networks [aria-busy="true"]')).not.toBeNull();
    expect(dom.root.querySelector('[role="alert"]')).toBeNull();
    expect(dom.root.querySelectorAll('.filesv2-share-facts__networks [role="listitem"] code')).toHaveLength(4);
    retryPage.resolve(last);
    await flush();
    expect(requests).toEqual(Array(2).fill({ shareId: share.id, networkAfter: "198.51.100.0/24" }));
    expect(text()).toContain("203.0.113.x");
    expect(text()).toContain("seit 18.10. · 9-mal");
    expect(text()).toContain("148-mal");
    expect(dom.root.querySelectorAll('.filesv2-share-facts__networks [role="listitem"] code')).toHaveLength(5);
    buttonNamed(dom.root, "Weniger anzeigen")!.click();
    await flush();
    expect(dom.root.querySelectorAll('.filesv2-share-facts__networks [role="listitem"] code')).toHaveLength(3);
    buttonNamed(dom.root, "2 weitere Netze")!.click();
    await flush();
    expect(text()).toContain("203.0.113.x");
    expect(requests).toHaveLength(2);
    buttonNamed(dom.root, "Link widerrufen")!.click();
    await flush();
    const dialog = dom.document.querySelector("dialog")!;
    buttonNamed(dialog, "Widerrufen")!.click();
    await flush();
    expect(dom.root.querySelector("[role='alert']")?.textContent).toBe("Der Link konnte nicht widerrufen werden.");
  });
  test("rows name the actor, a finding without a Cloud entry reads as a warning, and link figures stay flat", async () => {
    const { HistoryRow } = await import("../src/frontend/history-rows");
    const { historyRows } = await import("../src/frontend/history-actions");
    const rows = historyRows(
      [
        entry({
          action: "file.upload",
          actor: { kind: "user", userId: "mia", name: "Mia Schulz" },
          after: current("vertrieb/Proof.pdf", { directory: false }),
        }),
        entry({
          action: "item.differs",
          via: "observed",
          actor: { kind: "observed", userId: null, name: null },
          before: current("vertrieb/Proof.pdf", { directory: false }),
        }),
      ],
      { batches: false },
    );
    const { default: ShareHistory, createShareAccess } = await import("../src/frontend/ShareHistory");
    const share = {
      id: "22222222-2222-4222-8222-222222222222",
      kind: "download",
      title: "Druckdaten für Hoffmann",
      state: "active",
      expiresAt: null,
    } as ShareView;
    const counts: ShareAccessCounts = {
      from: "2026-09-21",
      to: "2026-10-20",
      timeline: { items: [], next: null },
      pageNetworks: null,
      pages: 214,
      downloads: 61,
      passwordFailed: 0,
      networks: { known: 37, overflow: false, incomplete: false, rolledUp: false, next: null, items: [] },
    };
    const dom = await mount(() => (
      <>
        <div role="list">
          {rows.map((row) => (
            <HistoryRow row={row} variant="compact" dated env={env} context="activity" />
          ))}
        </div>
        {(() => {
          const period = { from: "2026-09-21", to: "2026-10-20" };
          const links = createShareAccess({
            shares: () => [{ share, creatorName: null }],
            period: () => period,
            initial: { [share.id]: counts },
            load: async () => counts,
          });
          return <ShareHistory env={env} shares={links()} period={period} />;
        })()}
      </>
    ));
    await flush();
    const [person, observed] = [...dom.root.querySelectorAll(event)];
    expect(person!.textContent).toContain("Mia Schulz");
    expect(person!.querySelector('[data-k2-part="Icon"][data-tone="warn"]')).toBeNull();
    expect(observed!.textContent).toContain("ohne Eintrag in Cloud");
    expect(observed!.textContent).toContain("Ursache unbekannt");
    expect(observed!.querySelector('[data-k2-part="Icon"][data-tone="warn"]')).not.toBeNull();
    // Figures are a plain description list: value under its label's semantics, no stat cards.
    const figures = dom.root.querySelector("dl.filesv2-share-facts__stats")!;
    expect([...figures.querySelectorAll("dt")].map((term) => term.textContent)).toEqual([
      "Seitenaufrufe",
      "Downloads freigegeben",
      "Netze",
    ]);
    expect([...figures.querySelectorAll("dd")].map((value) => value.textContent)).toEqual(["214", "61", "37"]);
    expect(dom.root.querySelector(".k2b-stat-grid, .k2b-stat-cell")).toBeNull();
  });

  test("a later chain step names who moved it on, and an empty page with more pages never claims no history", async () => {
    const { default: MissingItemView } = await import("../src/frontend/MissingItemView");
    const { default: ItemHistory } = await import("../src/frontend/ItemHistory");
    const moved = entry({
      action: "item.move",
      time: "2026-10-14T14:40:00.000Z",
      before: gone("vertrieb/Kunden/Angebote 2025"),
      after: current("vertrieb/Archiv/Angebote 2025", { itemId: "f1" }),
    });
    const later = {
      activityId: "later",
      time: "2026-10-16T08:00:00.000Z",
      actor: { kind: "user" as const, userId: "jana", name: "Jana Berger" },
      via: "web",
      before: current("vertrieb/Archiv/Angebote 2025", { itemId: "f1" }),
      after: current("vertrieb/Archiv/2025/Angebote 2025", { itemId: "f1" }),
    };
    const loads: (string | null)[] = [];
    const dom = await mount(() => (
      <>
        <MissingItemView
          query="Angebote 2025"
          entries={[moved]}
          state="ready"
          onRetry={() => {}}
          hasMore={false}
          loadingMore={false}
          moreFailed={false}
          onLoadMore={() => {}}
          limitReached={false}
          env={env}
          loadChain={async () =>
            chain({
              hops: [later],
              endpoint: { baseId: "cloud:groups:vertrieb", path: "Archiv/2025/Angebote 2025", itemId: "f1" },
              certainty: "verified",
            })
          }
          retentionDays={365}
          filtered={false}
          onResetFilters={() => {}}
          onClearSearch={() => {}}
        />
        <ItemHistory
          env={env}
          directory={false}
          source="item"
          initial={{ source: "item", page: page([], "cursor-2") }}
          load={async (cursor) => {
            loads.push(cursor);
            return page([]);
          }}
        />
      </>
    ));
    await flush();
    const text = () => dom.root.textContent ?? "";
    expect(text()).toContain("Jana Berger hat es von Team Vertrieb › Archiv weiter nach Team Vertrieb › Archiv › 2025 verschoben");
    expect(text()).not.toContain("Noch keine Einträge");
    expect(text()).toContain("Bisher nichts Passendes");
    buttonNamed(dom.root, "Ältere anzeigen")!.click();
    await flush();
    expect(loads).toEqual(["cursor-2"]);
    expect(text()).toContain("Noch keine Einträge");
  });
  test("a vanished item offers recovery only as the server allows it now, and says so when that check fails", async () => {
    const trashed = entry({ action: "item.trash", before: gone("vertrieb/Kunden/Angebote 2025", { directory: true }) });
    const shown: unknown[] = [];
    const replies: ReturnType<typeof deferred<ActivityRecovery>>[] = [];
    const dom = await searchView([trashed], {
      actions: {
        onRestoreTrash: async () => ({ status: "restored" }),
        onShowTrash: (trash) => shown.push(trash),
        loadRecovery: () => {
          const reply = deferred<ActivityRecovery>();
          replies.push(reply);
          return reply.promise;
        },
      },
    });
    await flush();
    const text = () => dom.root.textContent ?? "";
    // The disappearance side now says it was a folder.
    expect(text()).toContain("Der Ordner kommt zurück");
    expect(text()).toContain("Dateien prüft, was du hier tun kannst");
    expect(buttonNamed(dom.root, "Wiederherstellen")).toBeUndefined();
    replies[0]!.reject(new Error("offline"));
    await flush();
    expect(dom.root.querySelector('[role="alert"]')?.textContent).toContain("Dateien konnte nicht prüfen, was du hier tun kannst.");
    buttonNamed(dom.root, "Erneut versuchen")!.click();
    await flush();
    const trash = { baseId: "cloud:groups:vertrieb", id: "33333333-3333-4333-8333-333333333333", canRestore: false };
    replies.at(-1)!.resolve({ oldLocation: { baseId: trash.baseId, path: "Kunden" }, trash, canMoveBack: false });
    await flush();
    // Still in the trash, but this person may not write the old place: no restore, the trash stays reachable.
    expect(buttonNamed(dom.root, "Wiederherstellen")).toBeUndefined();
    buttonNamed(dom.root, "Im Papierkorb zeigen")!.click();
    expect(shown).toEqual([trash]);
  });

  test("an unclear move opens only the old place the server checked, and a moved item moves back only when allowed", async () => {
    const opened: unknown[] = [];
    const movedBack: string[] = [];
    const unclear = entry({
      action: "item.move",
      state: "unclear",
      before: gone("vertrieb/Kunden/Messe 2026"),
      after: current("vertrieb/Archiv/Messe 2026"),
    });
    const dom = await searchView([unclear], {
      actions: {
        onRecheck: async () => {},
        onOpenOldLocation: (place) => opened.push(place),
        onMoveBack: async (value) => void movedBack.push(value.id),
        loadRecovery: async () => ({ oldLocation: { baseId: "cloud:groups:vertrieb", path: "Kunden" }, trash: null, canMoveBack: false }),
      },
    });
    await flush();
    buttonNamed(dom.root, "Alten Ort öffnen")!.click();
    expect(opened).toEqual([{ baseId: "cloud:groups:vertrieb", path: "Kunden" }]);
    expect(buttonNamed(dom.root, "Zurückverschieben")).toBeUndefined();
    expect(buttonNamed(dom.root, "Jetzt prüfen")).toBeDefined();
  });

  const accessShare = (id: string, title: string) => ({ id, kind: "download", title, state: "active", expiresAt: null }) as ShareView;
  const accessPeriod = (date: string, patch: Partial<ShareAccessPeriod> = {}): ShareAccessPeriod => ({
    date,
    granularity: "hour",
    pages: 0,
    downloads: 0,
    passwordFailed: 0,
    knownNetworks: null,
    pageNetworks: null,
    overflow: false,
    ...patch,
  });
  const accessCounts = (items: ShareAccessPeriod[], next: string | null = null): ShareAccessCounts => ({
    from: "2026-09-21",
    to: "2026-10-20",
    timeline: { items, next },
    pageNetworks: null,
    pages: 99,
    downloads: 2,
    passwordFailed: 0,
    networks: { known: 21, overflow: false, incomplete: true, rolledUp: false, next: null, items: [] },
  });
  const rowTimes = (root: ParentNode) =>
    [...root.querySelectorAll(".filesv2-history-rows > " + event + " time")].map((time) => time.getAttribute("datetime"));

  for (const outcome of ["new-period", "removed", "not_found", "share_access_cursor_expired"] as const) {
    test(`a network continuation cannot outlive its authorized counts: ${outcome}`, async () => {
      const { default: ShareHistory, createShareAccess } = await import("../src/frontend/ShareHistory");
      const { default: ItemHistory } = await import("../src/frontend/ItemHistory");
      const { FilesApiError } = await import("../src/frontend/file-preview");
      const share = accessShare("sample-link", "Team");
      const first = accessCounts([accessPeriod("2026-10-19T10:00:00.000Z", { pages: 99 })]);
      first.networks = {
        ...first.networks,
        known: 5,
        next: "198.18.3.0/24",
        items: Array.from({ length: 4 }, (_, index) => ({
          network: "198.18." + index + ".0/24",
          pages: 10 - index,
          downloads: 0,
          passwordFailed: 0,
          firstSeen: "2026-10-19T07:00:00.000Z",
          lastSeen: "2026-10-19T12:00:00.000Z",
        })),
      };
      const [period, setPeriod] = createSignal({ from: first.from, to: first.to });
      const [shown, setShown] = createSignal(true);
      const calls: { request: ShareAccessRequest; signal: AbortSignal; reply: ReturnType<typeof deferred<ShareAccessCounts>> }[] = [];
      const load = (request: ShareAccessRequest, signal: AbortSignal) => {
        const reply = deferred<ShareAccessCounts>();
        calls.push({ request, signal, reply });
        return reply.promise;
      };
      const dom = await mount(() => {
        const links = createShareAccess({
          shares: () => (shown() ? [{ share, creatorName: null }] : []),
          period,
          initial: { [share.id]: first },
          load,
        });
        return (
          <>
            <ShareHistory env={env} shares={links()} period={period()} />
            <ItemHistory
              env={env}
              directory
              source="team"
              initial={{ source: "team", page: page([]) }}
              load={async () => page([])}
              links={{ items: links(), state: "complete" }}
            />
          </>
        );
      });
      await flush();
      const totals = () => dom.root.querySelector(".filesv2-share-facts__stats dd")?.textContent;
      expect(totals()).toBe("99");
      expect(calls).toHaveLength(0);
      buttonNamed(dom.root, "2 weitere Netze")!.click();
      await flush();
      expect(calls[0]!.request).toEqual({ shareId: share.id, networkAfter: first.networks.next });
      if (outcome === "new-period" || outcome === "removed") {
        if (outcome === "new-period") setPeriod({ ...period(), from: "2026-10-01" });
        else setShown(false);
        await flush();
        expect(calls[0]!.signal.aborted).toBe(true);
        calls[0]!.reply.resolve(first);
      } else {
        calls[0]!.reply.reject(new FilesApiError(outcome, "Access failed"));
      }
      await flush();
      if (outcome === "not_found") {
        expect(totals()).toBeUndefined();
        expect(rowTimes(dom.root)).toEqual([]);
        expect(dom.root.textContent).not.toContain("198.18.");
        buttonNamed(dom.root.querySelector(".filesv2-share-history")!, "Erneut versuchen")!.click();
        await flush();
      }
      if (outcome === "removed") {
        expect(calls).toHaveLength(1);
      } else {
        expect(calls).toHaveLength(2);
        expect(calls[1]!.request).toEqual({ shareId: share.id });
        calls[1]!.reply.resolve({ ...accessCounts([]), ...period(), pages: 8 });
        await flush();
      }
      expect(totals()).toBe(outcome === "removed" ? undefined : "8");
      expect(dom.root.textContent).not.toContain("198.18.");
      expect(rowTimes(dom.root)).toEqual([]);
    });
  }

  test("item source changes hide old rows and counts through failure, retry from the first page, and retain same-source pages", async () => {
    const { default: ItemHistory } = await import("../src/frontend/ItemHistory");
    const { Show } = await import("solid-js");
    const old = entry({ action: "file.upload", after: current("vertrieb/Alt.pdf", { directory: false }) });
    const fresh = entry({
      action: "file.upload",
      time: "2026-10-19T08:00:00.000Z",
      after: current("vertrieb/Neu.pdf", { directory: false }),
    });
    const older = entry({
      action: "file.create",
      time: "2026-10-18T08:00:00.000Z",
      after: current("vertrieb/Neu.pdf", { directory: false }),
    });
    const [source, setSource] = createSignal("old");
    const [shown, setShown] = createSignal(true);
    const calls: { source: string; cursor: string | null; signal: AbortSignal; reply: ReturnType<typeof deferred<ActivityPage>> }[] = [];
    // The component's source contract holds independently of the parent's selection/remount strategy.
    const dom = await mount(() => (
      <Show when={shown()}>
        <ItemHistory
          env={env}
          directory={false}
          source={source()}
          initial={{ source: "old", page: page([old]) }}
          load={(cursor, signal) => {
            const reply = deferred<ActivityPage>();
            calls.push({ source: source(), cursor, signal, reply });
            return reply.promise;
          }}
        />
      </Show>
    ));
    await flush();
    expect(calls).toHaveLength(0);
    expect(rowTimes(dom.root)).toEqual([old.time]);

    setSource("new");
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ source: "new", cursor: null });
    expect(rowTimes(dom.root)).toEqual([]);
    expect(dom.root.querySelector(".filesv2-item-history")?.getAttribute("aria-busy")).toBe("true");
    expect(dom.root.querySelectorAll(placeholders)).toHaveLength(4);
    calls[0]!.reply.reject(new Error("offline"));
    await flush();
    expect(dom.root.querySelector("[role='alert']")?.textContent).toContain("Verlauf nicht geladen.");
    expect(dom.root.querySelector(".filesv2-item-history")?.getAttribute("aria-busy")).toBe("false");
    expect(rowTimes(dom.root)).toEqual([]);
    expect(dom.root.textContent).not.toContain("Noch keine Einträge");

    buttonNamed(dom.root, "Erneut versuchen")!.click();
    await flush();
    expect(calls[1]).toMatchObject({ source: "new", cursor: null });
    expect(rowTimes(dom.root)).toEqual([]);
    calls[1]!.reply.resolve(page([fresh], "new-older"));
    await flush();
    expect(rowTimes(dom.root)).toEqual([fresh.time]);
    expect(dom.root.textContent).not.toContain("Alt.pdf");
    buttonNamed(dom.root, "Ältere anzeigen")!.click();
    await flush();
    expect(calls[2]).toMatchObject({ source: "new", cursor: "new-older" });
    calls[2]!.reply.reject(new Error("offline"));
    await flush();
    // A failed older page belongs to the same source: keep its good first page and retry its cursor.
    expect(rowTimes(dom.root)).toEqual([fresh.time]);
    expect(dom.root.querySelector("[role='alert']")?.textContent).toContain("Ältere Einträge konnten nicht geladen werden.");
    buttonNamed(dom.root, "Erneut versuchen")!.click();
    await flush();
    expect(calls[3]).toMatchObject({ source: "new", cursor: "new-older" });
    calls[3]!.reply.resolve(page([older]));
    await flush();
    expect(rowTimes(dom.root)).toEqual([fresh.time, older.time]);
    expect(dom.root.querySelector("[role='alert']")).toBeNull();

    setSource("pending");
    await flush();
    setSource("last");
    await flush();
    expect(calls[4]!.signal.aborted).toBe(true);
    calls[4]!.reply.resolve(page([old]));
    await flush();
    expect(rowTimes(dom.root)).toEqual([]);
    setShown(false);
    await flush();
    expect(calls[5]!.signal.aborted).toBe(true);
    calls[5]!.reply.resolve(page([old]));
    await flush();
    expect(dom.root.textContent).toBe("");
  });

  test("a new access window hides old facts, rows and cursor through failure, while same-window refresh keeps good pages", async () => {
    const { default: ItemHistory } = await import("../src/frontend/ItemHistory");
    const { default: ShareHistory, createShareAccess } = await import("../src/frontend/ShareHistory");
    const { Show } = await import("solid-js");
    const share = accessShare("88888888-8888-4888-8888-888888888888", "Druckdaten");
    const old = accessCounts([accessPeriod("2026-10-18T08:00:00.000Z", { pages: 99 })], "old-window-cursor");
    const nextWindow = { from: "2026-10-01", to: "2026-10-20" };
    const fresh = {
      ...accessCounts([accessPeriod("2026-10-19T08:00:00.000Z", { pages: 7 })]),
      ...nextWindow,
      pages: 7,
    };
    const [period, setPeriod] = createSignal({ from: old.from, to: old.to });
    const [shown, setShown] = createSignal(true);
    const calls: {
      request: ShareAccessRequest;
      period: { from: string; to: string };
      signal: AbortSignal;
      reply: ReturnType<typeof deferred<ShareAccessCounts>>;
    }[] = [];
    const load = (request: ShareAccessRequest, signal: AbortSignal) => {
      const reply = deferred<ShareAccessCounts>();
      calls.push({ request, period: period(), signal, reply });
      return reply.promise;
    };
    let links!: ReturnType<typeof createShareAccess>;
    const dom = await mount(() => (
      <Show when={shown()}>
        {(() => {
          links = createShareAccess({ shares: () => [{ share, creatorName: null }], period, initial: { [share.id]: old }, load });
          return (
            <>
              <ShareHistory env={env} shares={links()} period={period()} />
              <ItemHistory
                env={env}
                directory
                source="druckdaten"
                initial={{ source: "druckdaten", page: page([]) }}
                load={async () => page([])}
                links={{ items: links(), state: "complete" }}
              />
            </>
          );
        })()}
      </Show>
    ));
    await flush();
    const access = () => links()[0]!.access;
    const facts = () => [...dom.root.querySelectorAll(".filesv2-share-facts__stats dd")].map((value) => value.textContent);
    const history = () => dom.root.querySelector(".filesv2-item-history")!;
    expect(calls).toHaveLength(0);
    expect(facts()).toEqual(["99", "2", "21"]);
    expect(rowTimes(dom.root)).toEqual(["2026-10-18T08:00:00.000Z"]);
    expect(access().hasMore()).toBe(true);

    setPeriod(nextWindow);
    await flush();
    expect(calls[0]).toMatchObject({ request: { shareId: share.id }, period: nextWindow });
    expect(access().pages()).toEqual([]);
    expect(access().hasMore()).toBe(false);
    expect(facts()).toEqual([]);
    expect(rowTimes(dom.root)).toEqual([]);
    expect(history().getAttribute("aria-busy")).toBe("true");
    expect(dom.root.querySelector(".filesv2-share-facts__skeleton")).not.toBeNull();
    calls[0]!.reply.reject(new Error("offline"));
    await flush();
    expect(history().getAttribute("aria-busy")).toBe("false");
    expect(history().querySelector("[role='alert']")?.textContent).toContain("Zugriffe nicht geladen.");
    expect(facts()).toEqual([]);
    expect(rowTimes(dom.root)).toEqual([]);
    expect(access().hasMore()).toBe(false);
    expect(dom.root.textContent).not.toContain("Noch keine Einträge");

    buttonNamed(history(), "Erneut versuchen")!.click();
    await flush();
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ request: { shareId: share.id }, period: nextWindow });
    expect(calls[1]!.request.timelineAfter).toBeUndefined();
    calls[1]!.reply.resolve(fresh);
    await flush();
    expect(access().pages()).toEqual([fresh]);
    expect(facts()).toEqual(["7", "2", "21"]);
    expect(rowTimes(dom.root)).toEqual(["2026-10-19T08:00:00.000Z"]);

    const refreshed = access().refresh();
    await flush();
    expect(facts()).toEqual(["7", "2", "21"]);
    expect(rowTimes(dom.root)).toEqual(["2026-10-19T08:00:00.000Z"]);
    calls[2]!.reply.reject(new Error("offline"));
    await refreshed;
    await flush();
    expect(access().pages()).toEqual([fresh]);
    expect(facts()).toEqual(["7", "2", "21"]);
    expect(rowTimes(dom.root)).toEqual(["2026-10-19T08:00:00.000Z"]);
    expect(history().querySelector("[role='alert']")?.textContent).toContain("Zugriffe nicht geladen.");
    buttonNamed(history(), "Erneut versuchen")!.click();
    await flush();
    expect(calls[3]).toMatchObject({ request: { shareId: share.id }, period: nextWindow });
    calls[3]!.reply.resolve({ ...fresh, pages: 8 });
    await flush();
    expect(facts()).toEqual(["8", "2", "21"]);
    expect(history().querySelector("[role='alert']")).toBeNull();

    setPeriod({ from: "2026-10-02", to: "2026-10-20" });
    await flush();
    setPeriod({ from: "2026-10-03", to: "2026-10-20" });
    await flush();
    expect(calls[4]!.signal.aborted).toBe(true);
    calls[4]!.reply.resolve(old);
    await flush();
    expect(facts()).toEqual([]);
    expect(rowTimes(dom.root)).toEqual([]);
    setShown(false);
    await flush();
    expect(calls[5]!.signal.aborted).toBe(true);
    calls[5]!.reply.resolve(old);
    await flush();
    expect(dom.root.textContent).toBe("");
  });

  test("link access joins the item history newest first, keeps four rows, and loads older access by cursor with one request per link", async () => {
    const { default: ItemHistory } = await import("../src/frontend/ItemHistory");
    const { default: ShareHistory, createShareAccess } = await import("../src/frontend/ShareHistory");
    const share = accessShare("55555555-5555-4555-8555-555555555555", "Druckdaten für Hoffmann");
    const folder = current("vertrieb/Druckdaten");
    const items = [
      entry({
        action: "file.upload",
        time: "2026-10-16T12:20:00.000Z",
        after: current("vertrieb/Druckdaten/Proof.pdf", { directory: false }),
      }),
      entry({ action: "share.create", time: "2026-10-01T07:12:00.000Z", after: folder }),
      entry({ action: "folder.create", time: "2026-09-30T14:45:00.000Z", after: folder }),
    ];
    const requests: ShareAccessRequest[] = [];
    const load = async (request: ShareAccessRequest) => {
      requests.push(request);
      return request.timelineAfter
        ? accessCounts([
            accessPeriod("2026-10-15T00:00:00.000Z"),
            accessPeriod("2026-09-01T00:00:00.000Z", { granularity: "day", pages: 5 }),
          ])
        : accessCounts(
            [
              accessPeriod("2026-10-18T20:00:00.000Z", { pages: 96, pageNetworks: 1, knownNetworks: 21, downloads: 3 }),
              accessPeriod("2026-10-17T08:00:00.000Z", { downloads: 2 }),
              accessPeriod("2026-10-15T08:00:00.000Z", { pages: 3, downloads: 1 }),
            ],
            "2026-10-15T08:00:00.000Z",
          );
    };
    const period = { from: "2026-09-21", to: "2026-10-20" };
    const dom = await mount(() => {
      const links = createShareAccess({ shares: () => [{ share, creatorName: "Mia Schulz" }], period: () => period, load });
      return (
        <>
          <ShareHistory env={env} shares={links()} period={period} />
          <ItemHistory
            env={env}
            directory
            source="druckdaten"
            initial={{ source: "druckdaten", page: page(items) }}
            load={async () => page(items)}
            links={{ items: links(), state: "complete" }}
          />
        </>
      );
    });
    await flush();
    const text = () => dom.root.textContent ?? "";
    // Facts and history read one query: one first-page request for the link, none for the SSR activity page.
    expect(requests).toEqual([{ shareId: share.id }]);
    // The access timeline may still hold rows newer than the older changes, so those wait.
    expect(rowTimes(dom.root)).toEqual([
      "2026-10-18T20:00:00.000Z",
      "2026-10-17T08:00:00.000Z",
      "2026-10-16T12:20:00.000Z",
      "2026-10-15T08:00:00.000Z",
    ]);
    const accesses = [...dom.root.querySelectorAll(event)].filter((row) => row.textContent?.includes("Link „Druckdaten für Hoffmann“"));
    expect(accesses).toHaveLength(3);
    for (const row of accesses) {
      expect(row.querySelector('[data-k2-part="Icon"][data-name="link"]')).not.toBeNull();
      expect(row.querySelector("button")).toBeNull();
    }
    expect(text()).toContain("Die Seite des Links wurde 96-mal aus einem Netz aufgerufen");
    expect(text()).toContain("18.10., 22:00 bis 23:00");
    expect(text()).toContain("Link „Druckdaten für Hoffmann“");
    expect(text()).toContain("3 Downloads freigegeben");
    expect(text()).toContain("1 Download freigegeben");
    expect(text()).toContain("Über den Link wurden 2 Downloads freigegeben");
    expect(text()).toContain("Die Seite des Links wurde 3-mal aufgerufen");
    // Facts keep their place: figures, networks and no timeline of their own.
    expect(dom.root.querySelector(".filesv2-share-facts__periods")).toBeNull();
    expect(text()).not.toContain("Zugriffe nach Zeit");
    expect(buttonNamed(dom.root, "2 ältere anzeigen")).toBeUndefined();
    buttonNamed(dom.root, "Ältere anzeigen")!.click();
    await flush();
    expect(requests).toEqual([{ shareId: share.id }, { shareId: share.id, timelineAfter: "2026-10-15T08:00:00.000Z" }]);
    // Empty buckets stay out; a rolled-up day names the whole day.
    expect(rowTimes(dom.root)).toEqual([
      "2026-10-18T20:00:00.000Z",
      "2026-10-17T08:00:00.000Z",
      "2026-10-16T12:20:00.000Z",
      "2026-10-15T08:00:00.000Z",
      "2026-10-01T07:12:00.000Z",
      "2026-09-30T14:45:00.000Z",
      "2026-09-01T00:00:00.000Z",
    ]);
    expect(text()).toContain("01.09., ganzer Tag");
    expect(buttonNamed(dom.root, "Ältere anzeigen")).toBeUndefined();
    buttonNamed(dom.root, "Weniger anzeigen")!.click();
    await flush();
    expect(rowTimes(dom.root)).toHaveLength(4);
    expect(buttonNamed(dom.root, "3 ältere anzeigen")).toBeDefined();
  });

  test("failed or pending link access never reads as an empty or complete history, recovers in place, and aborts when the link leaves", async () => {
    const { default: ItemHistory } = await import("../src/frontend/ItemHistory");
    const { createShareAccess } = await import("../src/frontend/ShareHistory");
    const first = accessShare("66666666-6666-4666-8666-666666666666", "Druckdaten");
    const second = accessShare("77777777-7777-4777-8777-777777777777", "Angebote");
    const upload = entry({
      action: "file.upload",
      time: "2026-10-16T12:20:00.000Z",
      after: current("vertrieb/Druckdaten/Proof.pdf", { directory: false }),
    });
    const calls: { request: ShareAccessRequest; signal: AbortSignal; reply: ReturnType<typeof deferred<ShareAccessCounts>> }[] = [];
    const [shares, setShares] = createSignal<{ share: ShareView; creatorName: string | null }[]>([{ share: first, creatorName: null }]);
    const [state, setState] = createSignal<"loading" | "partial" | "complete">("loading");
    const dom = await mount(() => {
      const links = createShareAccess({
        shares,
        period: () => ({ from: "2026-09-21", to: "2026-10-20" }),
        load: (request, signal) => {
          const reply = deferred<ShareAccessCounts>();
          calls.push({ request, signal, reply });
          return reply.promise;
        },
      });
      return (
        <ItemHistory
          env={env}
          directory
          source="druckdaten"
          initial={{ source: "druckdaten", page: page([upload]) }}
          load={async () => page([upload])}
          links={{ items: links(), state: state() }}
        />
      );
    });
    await flush();
    const text = () => dom.root.textContent ?? "";
    // Known changes show at once; pending links keep the history busy, never "no entries".
    expect(rowTimes(dom.root)).toEqual(["2026-10-16T12:20:00.000Z"]);
    expect(dom.root.querySelector(".filesv2-item-history")?.getAttribute("aria-busy")).toBe("true");
    setState("complete");
    calls[0]!.reply.reject(new Error("forbidden"));
    await flush();
    expect(dom.root.querySelector("[role='alert']")?.textContent).toContain("Zugriffe nicht geladen.");
    expect(rowTimes(dom.root)).toEqual(["2026-10-16T12:20:00.000Z"]);
    expect(text()).not.toContain("Noch keine Einträge");
    buttonNamed(dom.root, "Erneut versuchen")!.click();
    await flush();
    expect(calls).toHaveLength(2);
    calls[1]!.reply.resolve(accessCounts([accessPeriod("2026-10-18T20:00:00.000Z", { pages: 4 })]));
    await flush();
    expect(rowTimes(dom.root)).toEqual(["2026-10-18T20:00:00.000Z", "2026-10-16T12:20:00.000Z"]);
    expect(dom.root.querySelector("[role='alert']")).toBeNull();
    // Further link pages unloaded: rows stay.
    setState("partial");
    await flush();
    expect(rowTimes(dom.root)).toEqual(["2026-10-18T20:00:00.000Z", "2026-10-16T12:20:00.000Z"]);
    setState("complete");
    // A link that leaves the loaded list aborts its request, and its late answer never appears.
    setShares([{ share: second, creatorName: null }]);
    await flush();
    expect(calls).toHaveLength(3);
    expect(calls[2]!.request).toEqual({ shareId: second.id });
    expect(rowTimes(dom.root)).toEqual(["2026-10-16T12:20:00.000Z"]);
    setShares([]);
    await flush();
    expect(calls[2]!.signal.aborted).toBe(true);
    calls[2]!.reply.resolve(accessCounts([accessPeriod("2026-10-19T08:00:00.000Z", { pages: 7 })]));
    await flush();
    expect(rowTimes(dom.root)).toEqual(["2026-10-16T12:20:00.000Z"]);
  });

  test("a vanished item's chain names visible batch members and the execution link, without a second main action", async () => {
    const execution = { invocationId: "inv-1", requestId: null, callingApp: null, origin: "assistant" };
    const moved = entry({
      action: "item.move",
      via: "agent",
      batchId: "batch-1",
      execution,
      time: "2026-10-14T14:40:00.000Z",
      before: gone("vertrieb/Kunden/Angebote 2025"),
      after: current("vertrieb/Archiv/2025/Angebote 2025"),
    });
    // Another visible match of the same batch; the stored batch size never reaches the browser.
    const sibling = entry({
      action: "item.move",
      via: "agent",
      batchId: "batch-1",
      execution,
      time: "2026-10-14T14:40:00.000Z",
      before: gone("vertrieb/Kunden/Angebote 2025 Übersicht.xlsx", { directory: false }),
      after: current("vertrieb/Archiv/2025/Angebote 2025 Übersicht.xlsx", { directory: false }),
    });
    const renamed = entry({
      action: "item.rename",
      time: "2026-10-02T07:15:00.000Z",
      before: gone("vertrieb/Kunden/Angebote"),
      after: gone("vertrieb/Kunden/Angebote 2025"),
    });
    const { default: ActivityView } = await import("../src/frontend/ActivityView");
    const opened: unknown[] = [];
    const dom = await mount(() => (
      <ActivityView
        env={{ ...env, executionHref: (value) => `/app/filesv2/executions/${value.id}` }}
        filters={{ q: "Angebote 2025" }}
        onFiltersChange={() => {}}
        bases={[]}
        people={[]}
        initial={{ filters: { q: "Angebote 2025" }, page: page([moved, sibling, renamed]) }}
        load={async () => page([moved, sibling, renamed])}
        loadChain={async () =>
          chain({ endpoint: { baseId: "cloud:groups:vertrieb", path: "Archiv/2025/Angebote 2025", itemId: null }, certainty: "verified" })
        }
        loadBatch={async (value) => {
          expect(value.id).toBe(moved.id);
          return { visibleCount: 42, complete: true };
        }}
        actions={{ onOpen: (target) => opened.push(target), onMoveBack: async () => {} }}
        retentionDays={365}
      />
    ));
    await flush();
    const chainSection = dom.root.querySelector(".filesv2-history-chain")!;
    const lead = chainSection.querySelector(event)!;
    expect(lead.textContent).toContain("mit 41 weiteren Elementen");
    expect(lead.querySelector("a.filesv2-history-link")?.getAttribute("href")).toBe(`/app/filesv2/executions/${moved.id}`);
    // The hit above owns the jump; chain rows never repeat it.
    expect(chainSection.querySelector("button")).toBeNull();
    expect(buttonNamed(dom.root, "Dorthin springen")).toBeDefined();
  });

  test("a history search under a filter offers to take the filter back, and older entries say that they load", async () => {
    const { default: MissingItemView } = await import("../src/frontend/MissingItemView");
    const did: string[] = [];
    const [state, setState] = createSignal<"ready" | "error">("ready");
    const [older, setOlder] = createSignal({ hasMore: false, loadingMore: false });
    const dom = await mount(() => (
      <MissingItemView
        query="Angebote"
        entries={[]}
        state={state()}
        onRetry={() => did.push("retry")}
        hasMore={older().hasMore}
        loadingMore={older().loadingMore}
        moreFailed={false}
        onLoadMore={() => did.push("more")}
        limitReached={false}
        env={env}
        loadChain={async () => chain({})}
        retentionDays={365}
        filtered
        onResetFilters={() => did.push("reset")}
        onClearSearch={() => did.push("clear")}
      />
    ));
    const words = () => [...dom.root.querySelectorAll(".k2b-placeholder > :not(svg)")].map((element) => element.textContent);
    expect(words()).toEqual(["Auch im Verlauf nichts zu „Angebote“", "Du kannst die Filter zurücksetzen und deine Suche behalten."]);
    buttonNamed(dom.root, "die Filter zurücksetzen")!.click();
    setOlder({ hasMore: true, loadingMore: false });
    expect(words()).toEqual(["Bisher nichts Passendes", "Du kannst ältere Einträge laden."]);
    const more = buttonNamed(dom.root, "ältere Einträge laden")!;
    more.click();
    setOlder({ hasMore: true, loadingMore: true });
    expect(words()).toEqual(["Bisher nichts Passendes", "Ältere Einträge laden …"]);
    // the same button, so the focus stays; a second press waits
    expect(buttonNamed(dom.root, "Ältere Einträge laden …")).toBe(more);
    more.click();
    setState("error");
    expect(words()).toEqual(["Der Verlauf konnte nicht durchsucht werden", "Du kannst es mit denselben Filtern erneut versuchen."]);
    buttonNamed(dom.root, "erneut versuchen")!.click();
    expect(did).toEqual(["reset", "more", "retry"]);
  });

  test("missing-item batch context retries a failed read, marks a lower bound, and aborts on disposal", async () => {
    const { default: MissingItemView } = await import("../src/frontend/MissingItemView");
    const moved = entry({
      action: "item.move",
      batchId: "batch-1",
      before: gone("vertrieb/Angebote"),
      after: current("vertrieb/Archiv/Angebote"),
    });
    const calls: { signal: AbortSignal; reply: ReturnType<typeof deferred<ActivityBatchContext>> }[] = [];
    const [shown, setShown] = createSignal(true);
    const { Show } = await import("solid-js");
    await mount(() => (
      <Show when={shown()}>
        <MissingItemView
          query="Angebote"
          entries={[moved]}
          state="ready"
          onRetry={() => {}}
          hasMore={false}
          loadingMore={false}
          moreFailed={false}
          onLoadMore={() => {}}
          limitReached={false}
          env={env}
          loadChain={async () => chain({})}
          retentionDays={365}
          filtered={false}
          onResetFilters={() => {}}
          onClearSearch={() => {}}
          loadBatch={(_entry, signal) => {
            const reply = deferred<ActivityBatchContext>();
            calls.push({ signal, reply });
            return reply.promise;
          }}
        />
      </Show>
    ));
    await flush();
    expect(calls).toHaveLength(1);
    expect(dom.root.textContent).toContain("Weitere Elemente werden geprüft");
    calls[0]!.reply.reject(new Error("offline"));
    await flush();
    expect(dom.root.textContent).toContain("Die weiteren Elemente konnten nicht geprüft werden");
    buttonNamed(dom.root, "Erneut versuchen")!.click();
    await flush();
    calls[1]!.reply.resolve({ visibleCount: 500, complete: false });
    await flush();
    expect(dom.root.textContent).toContain("mit mindestens 499 weiteren Elementen");
    expect(dom.root.textContent).not.toContain("mit 499 weiteren Elementen");
    setShown(false);
    await flush();
    setShown(true);
    await flush();
    expect(calls).toHaveLength(3);
    setShown(false);
    await flush();
    expect(calls[2]!.signal.aborted).toBeTrue();
    calls[2]!.reply.resolve({ visibleCount: 42, complete: true });
    await flush();
    expect(dom.root.textContent).toBe("");
  });
});
