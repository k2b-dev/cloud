import { FakeFiles, idOf } from "./files-server.fixture";

// The scenes the pictures and the layout tests of Files look at. Everything in them is made up.

export const MINE = idOf(1);
export const GARDEN = idOf(2);
export const PRICES = idOf(3);
export const PLANS = idOf(4);
export const SPRING = idOf(5);
export const ARCHIVE = idOf(6);

const words = {
  de: {
    garden: "Stadtgarten",
    prices: "Saatgut und Preise",
    archive: "Archiv",
    others: ["Bienenhaus", "Vereinskasse"],
    plans: "Beetpläne",
    spring: "Frühjahr 2027",
    photos: "Fotos",
    reading: "Messwert",
    files: [
      "Pflanzliste 2.xlsx",
      "Pflanzliste 10.xlsx",
      "Einladung Pflanztag.docx",
      "Hochbeet von oben.jpg",
      "Pachtvertrag.pdf",
      "Vortrag Kompost.pptx",
      "Gießplan.md",
    ],
    prefix: "Protokoll der gemeinsamen Sitzung von Vorstand und Beetgruppen über die Bewässerung im Sommer und die neue Pumpe",
  },
  en: {
    garden: "City garden",
    prices: "Seeds and prices",
    archive: "Archive",
    others: ["Bee house", "Club funds"],
    plans: "Bed plans",
    spring: "Spring 2027",
    photos: "Photos",
    reading: "Reading",
    files: [
      "Plant list 2.xlsx",
      "Plant list 10.xlsx",
      "Planting day invitation.docx",
      "Raised bed from above.jpg",
      "Lease.pdf",
      "Compost talk.pptx",
      "Watering plan.md",
    ],
    prefix: "Minutes of the joint meeting of the board and the bed groups about watering in summer and the new pump",
  },
};
export type SceneLocale = keyof typeof words;

const people = ["Jonas Brandt", "Mara Weiss", "Ilse Okafor", "Deniz Aydın"];
const sizes = [48_200, 51_900, 236_000, 3_140_000, 312_400, 1_870_000, 205];
const times = ["2027-03-18T08:12:00.000Z", "2027-03-17T16:05:00.000Z", "2027-02-11T09:30:00.000Z", "2026-12-12T13:00:00.000Z"];
const change = (index: number) => ({ changedAt: times[index % times.length]!, changedBy: people[index % people.length]! });

/** Somebody with a few storages, one of them with folders and files. */
export const usual = (locale: SceneLocale = "de"): FakeFiles => {
  const t = words[locale];
  const files = new FakeFiles();
  files.storage(MINE, null);
  files.storage(GARDEN, t.garden, "admin", undefined, "plant-2");
  files.share(GARDEN, "jonas", "admin");
  files.share(GARDEN, "beds", "write");
  files.share(GARDEN, "ilse", "read");
  files.storage(PRICES, t.prices, "read", undefined, "tag");
  files.storage(ARCHIVE, t.archive, "write", undefined, "archive");
  t.others.forEach((name, index) => files.storage(idOf(7 + index), name, "write"));
  files.add(GARDEN, t.plans, null, { ...change(3), id: PLANS });
  files.add(GARDEN, t.photos, null, change(0));
  t.files.forEach((name, index) => files.add(GARDEN, name, sizes[index]!, change(index)));
  files.add(PLANS, t.spring, null, { ...change(1), id: SPRING });
  files.add(PLANS, t.files[0]!, 48_200, change(1));
  t.files.slice(0, 4).forEach((name, index) => files.add(PRICES, name, sizes[index]!, change(index + 1)));
  t.files.slice(2, 6).forEach((name, index) => files.add(MINE, name, sizes[index + 2]!, { ...change(index), changedBy: files.me }));
  return files;
};

/** The first visit: nobody has shared or stored anything. */
export const first = (): FakeFiles => {
  const files = new FakeFiles();
  files.storage(MINE, null);
  return files;
};

/** Forty shared storages, with long names and names that several of them have. */
export const many = (locale: SceneLocale = "de"): FakeFiles => {
  const files = usual(locale);
  const t = words[locale];
  for (let index = files.storages.length - 1; index < 36; index++) files.storage(idOf(100 + index), `${t.garden} ${index + 1}`, "write");
  files.storage(idOf(201), `${t.prefix} 2026`, "write");
  files.storage(idOf(202), t.archive, "write", "2026-11-02T08:00:00.000Z");
  files.storage(idOf(203), t.archive, "read", "2026-11-02T15:30:00.000Z");
  files.storage(idOf(204), t.archive, "read", "2026-05-20T15:30:00.000Z");
  return files;
};

/** Names that need more room than there is, in several scripts. */
export const longNames = (locale: SceneLocale = "de"): FakeFiles => {
  const files = first();
  const t = words[locale];
  files.storage(GARDEN, t.garden);
  files.add(GARDEN, `${t.prefix} (${t.archive})`, null, change(0));
  [
    `${t.prefix}.docx`,
    `${t.prefix} 2.docx`,
    `${"🌻🌿🐝".repeat(20)} 👩🏽‍🌾.jpg`,
    `${"محضر الاجتماع المشترك لمجلس الإدارة ومجموعات الحديقة ".repeat(3)}النهائي.pdf`,
    `${"UnbreakableName_without_any_space_".repeat(5)}final.xlsx`,
    "README",
    ".env",
  ].forEach((name, index) => files.add(GARDEN, name, sizes[index]!, change(index)));
  return files;
};

/** A folder with 5,000 files. */
export const thousands = (locale: SceneLocale = "de"): FakeFiles => {
  const files = first();
  files.storage(GARDEN, words[locale].garden);
  for (let index = 1; index <= 5000; index++)
    files.add(GARDEN, `${words[locale].reading} ${index}.csv`, 1000 + ((index * 7919) % 90_000), {
      ...change(index),
      id: idOf(0x10000 + index),
    });
  return files;
};
