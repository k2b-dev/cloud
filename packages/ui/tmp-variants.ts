import postcss from "postcss";
import sp from "postcss-selector-parser";

const isW = (n: any) => n?.type === "pseudo" && /^:where\(\s*solid-island\s*,\s*solid-client\s*\)$/.test(String(n).trim());
const compoundBefore = (p: any) => {
  const c = p.parent.nodes;
  let i = c.indexOf(p) - 1;
  while (i >= 0 && c[i].type !== "combinator") {
    if (isW(c[i])) return true;
    i--;
  }
  return false;
};
export type Edit = (has: any, selector: any) => boolean | void; // return true: drop the whole selector
export const edit = (css: string, fn: Edit): string => {
  const root = postcss.parse(css);
  root.walkRules((r) => {
    if (/keyframes$/i.test((r.parent as any)?.name ?? "")) return;
    if (!r.selector.includes(":has(")) return;
    const list = sp().astSync(r.selector);
    const keep = list.nodes.filter((s) => {
      let drop = false;
      s.walk((p: any) => {
        if (p.type === "pseudo" && p.value === ":has" && fn(p, s)) drop = true;
      });
      return !drop;
    });
    if (!keep.length) r.remove();
    else r.selector = keep.map((k) => String(k).trim()).join(",");
  });
  return root.toString();
};
export const wrapperHas = (has: any) => compoundBefore(has);
const thru = (a: any) => /solid-/.test(String(a));
const args = (has: any, pred: (a: any) => boolean) => {
  const left = has.nodes.filter((a: any) => !pred(a));
  if (!left.length) return true;
  has.nodes = left;
};
export const IN = ":where(solid-island>*,solid-client>*)";
export const ungate = (css: string) => {
  const root = postcss.parse(css);
  root.walkRules((r) => {
    if (!r.selector.includes(":where(:has(")) return;
    const list = sp().astSync(r.selector);
    list.walkPseudos((p: any) => {
      if (p.value !== ":is") return;
      const sels = p.nodes.map((n: any) => n.nodes);
      if (
        !sels.every(
          (n: any[]) =>
            n.at(-1)?.value === ":has" && n.length <= 2 && (n.length === 1 || /^:where\(:has\(/.test(String(n[0]).replace(/\s/g, ""))),
        ) ||
        !sels.some((n: any[]) => n.length === 2)
      )
        return;
      const args = sels.flatMap((n: any[]) => n.at(-1).nodes.map((a: any) => String(a).trim()));
      p.replaceWith(sp().astSync(`:has(${args.join(",")})`).nodes[0]!.nodes[0]!);
    });
    r.selector = String(list);
  });
  return root.toString();
};
export const unmark = (c: string) => {
  const root = postcss.parse(c);
  root.walkRules((r) => {
    if (r.selector.includes(":not(*)")) r.remove();
  });
  return root.toString();
};
export const wideRule = ".k2-ui :first-child:not(*),.k2-ui :last-child:not(*){color:inherit}";
export const old = (c: string) =>
  ungate(unmark(c))
    .replace(
      /:where\(:not\(solid-island\s*>\s*\*\):not\(solid-client\s*>\s*\*\)\s*,\s*solid-island(.*?)\s*>\s*\*\s*,\s*solid-client\1\s*>\s*\*\)/g,
      ":where(:not(:where(solid-island,solid-client)>*),:where(solid-island,solid-client)$1>*)",
    )
    .replace(
      /:where\(solid-island\s*>\s*((?:[a-z]+|\.[\w-]+|\[[^\]]*\]|:(?!first-child|last-child)[^,>]*)?)(\*|(?::first-child)?(?::last-child)?)\s*,\s*solid-client\s*>\s*\1\2\)/g,
      (_, _key: string, place: string) => (place === "*" ? "" : place.replace(/:(first|last)-child/g, ":where(:$1-child)")),
    );
export const after = (p: any): string[] => {
  const out: string[] = [];
  let node = p;
  while (node.parent && node.parent.type !== "root") {
    const c = node.parent;
    if (c.type === "selector")
      out.push(
        ...c.nodes
          .slice(c.nodes.indexOf(node) + 1)
          .filter((n: any) => n.type === "combinator")
          .map((n: any) => n.value.trim() || " "),
      );
    node = c;
  }
  return out;
};
const drop = (pred: (a: string) => boolean) => (c: string) => edit(c, (h) => args(h, (a) => pred(String(a).trim())));
const unkeyedArg = (a: string) => {
  const last = sp().astSync(a).nodes[0]!.nodes;
  let i = last.length;
  while (i > 0 && last[i - 1]!.type !== "combinator") i--;
  return !last.slice(i).some((n: any) => ["class", "id", "tag", "attribute"].includes(n.type));
};
export const V: Record<string, (css: string) => string> = {
  now: (c) => c,
  "now unmarked": unmark,
  wide: (c) => unmark(c) + wideRule,
  "tags only": ungate,
  main: old,
  noHas: (c) => edit(unmark(c), () => true),
  dropW: (c) => edit(c, (h) => wrapperHas(h)),
  dropThru: (c) => edit(c, (h) => (wrapperHas(h) ? undefined : args(h, thru))),
  dropGap: drop((a) => /:empty/.test(a) && /^[+]/.test(a)),
  dropPlusW: drop((a) => /^[+~]/.test(a) && /solid/.test(a)),
  dropChildW: drop((a) => !/^[+~]/.test(a) && />:where\(solid-island,solid-client\)>/.test(a)),
  dropPlace: drop((a) => /:(first|last|only)-child|:nth/.test(a)),
  dropUnkeyed: drop(unkeyedArg),
  onlySubject: (c) => edit(c, (h) => (after(h).length ? true : undefined)),
  noNth: (c) => c.replace(/:nth-(last-)?child\(1 of[^{},]*?:not\(:where\(solid-island:empty,solid-client:empty\)\)\)/g, ""),
};
export const hasRules = (css: string, plain = false): string[] => {
  const out: string[] = [];
  postcss.parse(css).walkRules((r) => {
    if (/keyframes$/i.test((r.parent as any)?.name ?? "") || !r.selector.includes(":has(")) return;
    out.push(plain ? r.selector : `${r.selector}{--x:1}`);
  });
  return out;
};
export const split = (rule: string) => {
  const at = rule.lastIndexOf("{");
  return {
    selectors: sp()
      .astSync(rule.slice(0, at))
      .nodes.map((n) => String(n).trim()),
    tail: rule.slice(at),
  };
};
export { postcss };
