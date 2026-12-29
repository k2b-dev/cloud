/**
 * A list of the file, by what its entries belong to. `split` asks for many small parts of one file. With this, a part looks only at
 * its own entries, so the time to split a file does not grow with the square of its size.
 */
export class Parted<Key> {
  private readonly by = new Map<Key, number[]>();
  private readonly always: number[] = [];
  /** `owners`: a part that has one of them has the entry. Undefined: every part has it. */
  constructor(
    owners: readonly (readonly Key[] | undefined)[],
    private readonly spend: (steps: number) => void,
  ) {
    for (const [at, keys] of owners.entries()) {
      if (!keys) this.always.push(at);
      for (const key of keys ?? []) {
        const list = this.by.get(key);
        if (list) list.push(at);
        else this.by.set(key, [at]);
      }
    }
  }
  /** Positions in the order of the list. */
  with(keys: Iterable<Key>): number[] {
    const found = new Set(this.always);
    for (const key of keys) for (const at of this.by.get(key) ?? []) found.add(at);
    this.spend(found.size);
    return [...found].sort((a, b) => a - b);
  }
}

/** The entries at `starts` and all above them, in the order of the list. `above` has -1 for an entry at the top. */
export const upwards = (above: readonly number[], starts: Iterable<number>): number[] => {
  const found = new Set<number>();
  for (const start of starts) for (let at = start; at >= 0 && !found.has(at); at = above[at]!) found.add(at);
  return [...found].sort((a, b) => a - b);
};
