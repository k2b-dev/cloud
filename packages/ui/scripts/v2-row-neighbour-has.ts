import selectorParser, { type Node, type Pseudo, type Selector } from "postcss-selector-parser";

// A virtual list or table adds and removes rows at every step of a scroll. A `:has()` that looks from such a row at the
// one after it is asked again for the rows around each change, and every row it reaches gets its style anew: three such
// rules made the steps of a long list a quarter slower (#6715). The rows are the slots of a list (`.k2-virtual-item`),
// the details of a table's phone form (`.k2-row-detail-item`) and the rows of a table (`tr`). The spacers beside them
// count too: a table's rules that left out its rows but not its spacers (`tr:not([data-virtual-index])`) cost as much.
// A `.k2-row` may ask its neighbour: in a long list it stands alone in its slot and has none, which costs nothing.

const ROW_CLASS = /^k2-(virtual-(item|slot|end|gap)|row-detail-item)$/;
const ROW_ATTRIBUTE = /^data-virtual-/;
const LISTS = new Set([":is", ":where"]);

/** The nodes of the compound that holds `node`. */
const compoundOf = (node: Node): Node[] => {
  const nodes = (node.parent as Selector).nodes;
  const at = nodes.indexOf(node as never);
  let start = at;
  let end = at + 1;
  while (start > 0 && nodes[start - 1]!.type !== "combinator") start--;
  while (end < nodes.length && nodes[end]!.type !== "combinator") end++;
  return nodes.slice(start, end);
};
const lastCompound = (selector: Selector): Node[] => (selector.nodes.length ? compoundOf(selector.nodes.at(-1)!) : []);

/** The compounds that describe the element a `:has()` stands on: its own and, inside `:is()` or `:not()`, the one around. */
const anchorOf = (has: Node): Node[] => {
  const own = compoundOf(has);
  const list = (has.parent as Selector).parent as Node | undefined;
  // only the last part inside `:is(…)` is the element that the compound around it describes
  if (list?.type !== "pseudo" || list.value === ":has" || own.at(-1) !== (has.parent as Selector).nodes.at(-1)) return own;
  return [...own, ...anchorOf(list)];
};

/** Whether `:not(…)` on the element leaves out the rows of a long list, and for a table's rows also its spacers. */
const leavesOutRows = (compound: readonly Node[], table: boolean): boolean => {
  const out = compound.flatMap((node) =>
    node.type === "pseudo" && node.value === ":not" ? node.nodes.filter((selector) => selector.nodes.length === 1) : [],
  );
  const names = out.map((selector) => String(selector).trim());
  return names.includes("[data-virtual-index]") && (!table || names.includes(".k2-virtual-gap"));
};

/** Whether an element that matches the compound can be a row of a long list; `unnamed`: also when it names no class or tag. */
const mayBeRow = (compound: readonly Node[], unnamed: boolean): boolean => {
  const named = compound.filter((node) => ["class", "id", "tag", "attribute"].includes(node.type));
  const table = named.some((node) => node.type === "tag" && node.value.toLowerCase() === "tr");
  if (leavesOutRows(compound, table)) return false;
  if (table) return true;
  if (
    named.some(
      (node) => (node.type === "class" && ROW_CLASS.test(node.value)) || (node.type === "attribute" && ROW_ATTRIBUTE.test(node.attribute)),
    )
  )
    return true;
  // another class, id or tag, or the place in a component, names something else
  if (named.some((node) => node.type !== "attribute" || node.attribute === "data-slot")) return false;
  const lists = compound.filter((node): node is Pseudo => node.type === "pseudo" && LISTS.has(node.value));
  // `:is(.a, .b)` is what its parts are; a compound that names nothing, or only a state, can be any row
  return lists.length ? lists.every((list) => list.nodes.some((selector) => mayBeRow(lastCompound(selector), unnamed))) : unnamed;
};

/**
 * Every `:has()` argument in a selector that makes a row of a long list ask the rows beside it. `unnamed`: in v2's own
 * sheet an element known only by a state (`[data-selected]:has(+ …)`) can be such a row; another sheet writes it for
 * its own markup.
 */
export const rowNeighbourHas = (selector: string, unnamed: boolean): string[] => {
  const found: string[] = [];
  if (!/:has\(/i.test(selector) || !/[+~]/.test(selector)) return found;
  selectorParser((root) => {
    root.walkPseudos((pseudo) => {
      if (pseudo.value.toLowerCase() !== ":has") return;
      for (const argument of pseudo.nodes) {
        const first = argument.nodes[0];
        const sibling = (node?: Node) => node?.type === "combinator" && /[+~]/.test(node.value);
        // from the row itself (`tr:has(+ …)`), or from its list down to two of its rows (`.k2-virtual:has(> … + …)`)
        const beside = argument.nodes.some(
          (node, index) => index > 0 && sibling(node) && mayBeRow(compoundOf(argument.nodes[index - 1]!), false),
        );
        if (beside || (sibling(first) && mayBeRow(anchorOf(pseudo), unnamed))) found.push(String(argument).trim());
      }
    });
  }).processSync(selector);
  return found;
};
