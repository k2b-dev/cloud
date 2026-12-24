import { sharedConfig } from "solid-js";
import { renderToString } from "solid-js/web";
import { showcases } from "./components";
import { Live } from "./Live";
import { variantValues } from "./values";

const drawn = new Map<string, Record<string, string>>();

/**
 * The variants as pictures: each example rendered once on the server. The page shows them inert and never hydrates them,
 * so it carries no example code. A variant that is open or fetches its content needs a window and has no picture here.
 */
export function tilesOf(slug: string): Record<string, string> {
  const known = drawn.get(slug);
  if (known) return known;
  const item = showcases[slug]!;
  // The page around it is being rendered: its hydration keys must not count these elements.
  const page = sharedConfig.context;
  const tiles: Record<string, string> = {};
  try {
    Object.keys(item.variants).forEach((name, index) => {
      const values = variantValues(item, name);
      if (item.loads || item.opens === true || (item.opens && values.open)) return;
      const html = renderToString(() => <Live slug={slug} values={values} />, { renderId: `tile-${slug}-${index}-` });
      tiles[name] = html.replace(/ data-hk="?[^\s">]*"?/g, "").replace(/<!--[$/]?-->/g, "");
    });
  } finally {
    sharedConfig.context = page;
  }
  drawn.set(slug, tiles);
  return tiles;
}
