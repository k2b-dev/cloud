import type { Storage } from "../contracts";

type Named = Pick<Storage, "id" | "name" | "createdAt">;

/**
 * The storages by name, each with words that tell it from every other: two may have the same name, and then the date they
 * were created stands behind it, with the time when the day is the same, and the end of the ID when nothing else is left.
 */
export const nameStorages = <T extends Named>(
  storages: readonly T[],
  { locale, timeZone }: { locale: string; timeZone: string },
): { storage: T; label: string }[] => {
  const order = new Intl.Collator(locale, { numeric: true });
  const day = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone });
  const moment = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium", timeZone });
  const name = (storage: Named) => storage.name ?? "";
  const ways: ((storage: Named) => string)[] = [
    name,
    (storage) => `${name(storage)} · ${day.format(new Date(storage.createdAt))}`,
    (storage) => `${name(storage)} · ${moment.format(new Date(storage.createdAt))}`,
    (storage) => `${name(storage)} · ${storage.id.slice(-6)}`,
  ];
  // What looks the same to a reader counts as the same: capital letters do not tell two names apart in a list.
  const groups = new Map<string, T[]>();
  for (const storage of storages) {
    const key = name(storage).toLocaleLowerCase(locale);
    groups.set(key, [...(groups.get(key) ?? []), storage]);
  }
  return [...groups.values()]
    .flatMap((group) => {
      const way = ways.find((words) => new Set(group.map((storage) => words(storage).toLocaleLowerCase(locale))).size === group.length);
      return group.map((storage) => ({ storage, label: (way ?? name)(storage) }));
    })
    .sort((a, b) => order.compare(name(a.storage), name(b.storage)) || (a.storage.createdAt < b.storage.createdAt ? -1 : 1));
};
