export const besides = ["title", "button", "iconBefore", "iconAfter", "icons", "menu", "popover", "meta", "text"] as const;

export type Beside = (typeof besides)[number];

export type Head = {
  lang: "en" | "de";
  counts?: boolean;
  /** Where the longest of the ten labels stands. */
  longest?: number;
  current: number;
  end?: boolean;
  /** What stands beside the tabs in the start and shares the bar's shortage with them. */
  beside?: Beside;
};

export type Scene = { heads: readonly Head[] };

const words = {
  en: ["All", "Waiting for a signature", "Drafts", "In progress", "Review", "Upcoming", "Invoiced", "Completed", "Paid out", "Archive"],
  de: [
    "Alle",
    "Wartet auf eine Unterschrift",
    "Entwürfe",
    "In Arbeit",
    "Prüfung",
    "Geplant",
    "Berechnet",
    "Erledigt",
    "Ausgezahlt",
    "Archiv",
  ],
};

/** The ten labels of a head in their order: the longest one moved to `longest`. */
export const labelsOf = (head: Head) => {
  const list = [...words[head.lang]];
  const [long] = list.splice(1, 1);
  list.splice(head.longest ?? 1, 0, long!);
  return list;
};
