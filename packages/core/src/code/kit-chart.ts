import { resolveDescription } from "@k2b/cloud/descriptions";
import { i18n } from "@k2b/stdlib";

const chartMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: { empty: "Nothing to show yet.", unavailable: "This chart cannot be drawn on a page." },
    de: { empty: "Noch nichts zu zeigen.", unavailable: "Dieses Diagramm lässt sich auf einer Seite nicht zeichnen." },
  },
});

/**
 * Draws one chart description into an element of a Code page's frame, as `cloud.chart` asks: Cloud's chart renderer
 * makes a self-contained SVG from the data, in the page's own origin. The element gets the kit's `chart` class, the
 * title as its heading and the drawing, or a line that says why there is none.
 */
export function draw(element: Element, spec: unknown, locale: string): void {
  const { t } = chartMessages.resolve([locale]);
  const drawing = resolveDescription(spec as Parameters<typeof resolveDescription>[0], locale);
  const title = spec && typeof spec === "object" && "title" in spec && typeof spec.title === "string" ? spec.title : "";
  element.classList.add("chart");
  const parts: Node[] = [];
  if (title) {
    const heading = document.createElement("h3");
    heading.textContent = title;
    parts.push(heading);
  }
  if (drawing.mode === "snapshot") {
    const holder = document.createElement("div");
    holder.innerHTML = drawing.snapshot.svg;
    const svg = holder.querySelector("svg");
    if (svg) {
      svg.setAttribute("role", "img");
      if (title) svg.setAttribute("aria-label", title);
      parts.push(svg);
    }
  } else {
    const line = document.createElement("p");
    line.className = "muted";
    line.textContent = drawing.mode === "empty" ? (drawing.empty ?? t.empty) : t.unavailable;
    parts.push(line);
  }
  element.replaceChildren(...parts);
}
