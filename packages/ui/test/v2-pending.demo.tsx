import { createSignal } from "solid-js";
import { Button, Pane, Pending, type PendingItem, Table, Workspace } from "../src/v2";

const picture =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='40'%3E%3Crect width='40' height='40' fill='%230e7490'/%3E%3C/svg%3E";

/** `press`: what the tile is, a link, a button or plain text. */
type Kind = Omit<PendingItem, "href" | "onNavigate" | "onOpen" | "end" | "current"> & { press?: "button" | "none"; more?: boolean };
const kinds: Kind[] = [
  {
    mark: { icon: "file-check" },
    count: 3,
    label: "Angebote freigeben",
    detail: "Büro Nord",
    amount: "2.040,00 €",
    due: { label: "Heute", tone: "warn" },
  },
  {
    mark: { icon: "bell" },
    count: 12,
    label: "Erinnerungen senden",
    detail: "An sieben Kunden",
    amount: "8.315,50 €",
    due: { label: "2 Tage zu spät", tone: "bad" },
    press: "button",
  },
  { mark: { icon: "truck" }, count: 2, label: "Lieferungen bestätigen", detail: "Lager West", due: { label: "15. Dez." } },
  { mark: { icon: "package" }, label: "Klebeband nachbestellen", detail: "Nur noch eine Rolle", more: true },
  { mark: { icon: "receipt" }, count: 5, label: "Belege prüfen", amount: "182,30 €" },
  { mark: { icon: "calendar" }, count: 4, label: "Termine abstimmen", due: { label: "Morgen" }, press: "button" },
  { mark: { icon: "box" }, count: 1, label: "Rücksendungen annehmen", detail: "Seit gestern", press: "none" },
  { mark: { icon: "tag" }, label: "Etiketten drucken" },
  { mark: { icon: "photo", image: picture }, count: 7, label: "Bilder zuordnen", detail: "Neue Artikel" },
];

export type PendingState = {
  count: number;
  loading: boolean;
  /** The label of the kind whose filter is set. */
  set?: string;
  /** Counts how often the list was drawn anew: every count is higher by it. */
  turn: number;
  reversed: boolean;
  /** A press also turns the order around. */
  turns: boolean;
  words: "own" | "long" | "single";
  end: boolean;
  /** The first two tiles take a choice of an account; "plain" gives them no target of their own. */
  choice?: "own" | "long" | "plain";
  account: string;
  /** What the amount of the chosen account is doing. */
  amount: "there" | "loading" | "empty" | "failed";
};
declare global {
  interface Window {
    __pending: (change: Partial<PendingState>) => void;
    /** What the items heard: "navigate:", "open:" or "choose:" and the label or the account. */
    __pendingLog: string[];
  }
}

const accounts = [
  { value: "main", label: "Girokonto" },
  { value: "save", label: "Rücklagen" },
  { value: "long", label: "Gemeinschaftskonto der Werkstatt am Fluss für Material, Miete und Versicherungen" },
];
const details = { there: "Dezember", loading: "Wird geladen…", empty: "Keine Umsätze", failed: "Nicht geladen" };

const rows = Array.from({ length: 2000 }, (_, i) => ({ id: String(i), name: `Position ${i}`, group: String(Math.floor(i / 200)) }));

export const Demo = () => {
  const [state, setState] = createSignal<PendingState>({
    count: 5,
    loading: false,
    turn: 0,
    reversed: false,
    turns: false,
    words: "own",
    end: true,
    account: "main",
    amount: "there",
  });
  const change = (next: Partial<PendingState>) => setState((was) => ({ ...was, ...next }));
  if (typeof window !== "undefined") {
    window.__pending = change;
    window.__pendingLog = [];
  }
  const press = (how: string, label: string) => {
    window.__pendingLog.push(`${how}:${label}`);
    const was = state();
    change({ set: was.set === label ? undefined : label, turn: was.turn + 1, reversed: was.turns ? !was.reversed : was.reversed });
  };
  // new objects on every change, as an application makes them from its data
  const items = (): PendingItem[] => {
    const { count, set, turn, reversed, words, end } = state();
    const made = kinds.slice(0, count).map(({ press: kind, more, ...own }): PendingItem => {
      const label = own.label;
      return {
        ...own,
        ...(own.count === undefined ? {} : { count: Number(own.count) + turn }),
        ...(words === "long" ? { label: `${label} ${label} ${label} ${label}`, detail: `${own.detail ?? label}, `.repeat(9) } : {}),
        ...(words === "single" ? { detail: undefined, due: undefined } : {}),
        ...(end && more ? { end: <Button icon="dots" label="Mehr" variant="ghost" /> } : {}),
        ...(kind === "none"
          ? {}
          : {
              current: set === label,
              ...(kind === "button"
                ? { onOpen: () => press("open", label) }
                : { href: set === label ? "#alle" : `#${own.mark?.icon}`, onNavigate: () => press("navigate", label) }),
            }),
      };
    });
    const { choice, account, amount } = state();
    if (choice)
      for (const [place, item] of made.slice(0, 2).entries())
        made[place] = {
          ...item,
          ...(choice === "plain" ? { href: undefined, onNavigate: undefined, onOpen: undefined } : {}),
          detail: details[amount],
          due: undefined,
          amount: amount === "there" ? item.amount : undefined,
          choice: {
            label: "Konto",
            options: accounts,
            value: choice === "long" ? "long" : account,
            onChange: (value) => {
              window.__pendingLog.push(`choose:${value}`);
              change({ account: value });
            },
          },
        };
    return reversed ? made.reverse() : made;
  };
  return (
    <Workspace>
      <Pane label="Bestand">
        <Pending label="Anstehend" items={items()} loading={state().loading} />
        <Table
          label="Artikel"
          rows={rows}
          virtual={{}}
          rowKey={(row) => row.id}
          select={{ selected: [], onChange: () => {}, all: "Alles auswählen", row: (row) => row.name }}
          group={(row) => ({ key: row.group, head: () => `Gruppe ${row.group}` })}
          columns={[
            {
              title: "Artikel",
              mark: () => ({ icon: "package" }),
              cell: (row) => row.name,
              rest: true,
              width: { min: 220, default: 400 },
              sort: { onSort: () => {} },
            },
            { title: "Nummer", cell: (row) => row.id, width: { fixed: 110 } },
          ]}
        />
      </Pane>
    </Workspace>
  );
};
