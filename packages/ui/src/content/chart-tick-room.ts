/**
 * A chart is drawn once at its drawing width and CSS stretches it to its box; labels keep their pixel size. On a box
 * narrower than the drawing, neighbouring date labels would meet. Each label therefore names the box width it needs:
 * every second label gives way first, then every fourth, and the first label always stays. The width a label needs is
 * where the labels that remain at its level have the room of the widest label between them.
 */
export const tickRooms = (positions: readonly number[], texts: readonly string[], drawWidth: number): number[] => {
  if (positions.length < 2 || !(drawWidth > 0)) return positions.map(() => 0);
  let spacing = Number.POSITIVE_INFINITY;
  for (let index = 1; index < positions.length; index++) spacing = Math.min(spacing, positions[index]! - positions[index - 1]!);
  if (!(spacing > 0)) return positions.map(() => 0);
  // About 5.6 px a character at the tick labels' 10 px, and a gap between neighbours.
  const label = Math.max(...texts.map((text) => text.length)) * 5.6 + 12;
  return positions.map((_, index) => {
    if (index === 0) return 0;
    // The level of a label is how many times its place halves: 1, 3, 5 give way first, then 2, 6, 10, then 4, 12, …
    const level = Math.log2(index & -index);
    return Math.ceil((label * drawWidth) / (spacing * 2 ** level));
  });
};

/** The style that lets CSS hide a time label (`data-time-tick`) in a box narrower than it needs (`tickRooms`). */
export const tickRoomStyle = (room: number) => (room > 0 ? ` style="--k2b-tick-room:${room}px"` : "");

const tickLabel = /<text class="stdlib-chart-tick-label[^"]*"[^>]*>[^<]*<\/text>/g;
const attribute = (tag: string, name: string) => new RegExp(` ${name}="(-?[\\d.]+)"`).exec(tag)?.[1];

/**
 * Marks the X tick labels of a line drawing that its host stretches (`data-stretch`) with the box width each needs.
 * The X labels are the bottom row of tick labels, the lowest `y` that several labels share; Y labels each have their
 * own. The drawing itself stays as the renderer made it, so only stretching hosts carry the marks.
 */
export const stretchedTickRoomsSvg = (svg: string): string => {
  const drawWidth = Number(/viewBox="0 0 ([\d.]+) /.exec(svg)?.[1]);
  if (!(drawWidth > 0)) return svg;
  const labels = [...svg.matchAll(tickLabel)].map((match) => ({
    tag: match[0],
    x: Number(attribute(match[0], "x")),
    y: attribute(match[0], "y"),
    text: />([^<]*)</.exec(match[0])?.[1] ?? "",
  }));
  const shared = new Map<string, number>();
  for (const label of labels) if (label.y !== undefined) shared.set(label.y, (shared.get(label.y) ?? 0) + 1);
  const row = [...shared]
    .filter(([, count]) => count > 1)
    .map(([y]) => y)
    .sort((a, b) => Number(b) - Number(a))[0];
  const axis = labels.filter((label) => label.y === row && Number.isFinite(label.x));
  if (axis.length < 2) return svg;
  const rooms = tickRooms(
    axis.map((label) => label.x),
    axis.map((label) => label.text),
    drawWidth,
  );
  const marks = new Map(axis.map((label, index) => [label, rooms[index]!]));
  let next = 0;
  return svg.replace(tickLabel, (tag) => {
    const label = labels[next++];
    const room = label ? marks.get(label) : undefined;
    if (room === undefined) return tag;
    // A responsive drawing already gives each label a style; the room joins it, a second attribute would be ignored.
    const marked = tag.replace(/^<text /, "<text data-time-tick ");
    if (room <= 0) return marked;
    return / style="/.test(marked)
      ? marked.replace(/ style="([^"]*)"/, (_match, style: string) => ` style="${style};--k2b-tick-room:${room}px"`)
      : marked.replace(/^(<text[^>]*)>/, `$1${tickRoomStyle(room)}>`);
  });
};

/**
 * The first X label of a line or scatter drawing that its host stretches starts at its tick instead of standing in
 * its middle. Y labels end left of the value axis and the first X label then begins at or right of it, so the two
 * never meet at the corner where the axes meet. A short box brings the row of X labels within a few pixels of the
 * lowest Y label (text keeps its size while the drawing's height shrinks), and a label in its middle reached across
 * the axis. The drawing itself stays as the renderer made it, so only stretching hosts carry the change.
 */
export const stretchedAxisCornerSvg = (svg: string): string => {
  const labels = [...svg.matchAll(tickLabel)].map((match) => ({
    tag: match[0],
    at: match.index ?? 0,
    x: Number(attribute(match[0], "x")),
    y: attribute(match[0], "y"),
  }));
  const shared = new Map<string, number>();
  for (const label of labels) if (label.y !== undefined) shared.set(label.y, (shared.get(label.y) ?? 0) + 1);
  const row = [...shared]
    .filter(([, count]) => count > 1)
    .map(([y]) => y)
    .sort((a, b) => Number(b) - Number(a))[0];
  const axis = labels.filter((label) => label.y === row && Number.isFinite(label.x));
  if (!axis.length) return svg;
  const first = axis[0]!;
  const last = axis[axis.length - 1]!;
  const result = svg.replace(tickLabel, (tag, at) => {
    if (attribute(tag, "y") !== row) return tag;
    const anchored = at === first.at ? tag.replace('text-anchor="middle"', 'text-anchor="start"') : tag;
    return anchored.replace(" text-anchor=", ' data-x-tick="" text-anchor=');
  });
  // A vertical reference has its label four drawing units to its right. At the far edge, face inward.
  return result.replace(/<text class="stdlib-chart-reference-label"[^>]*>/g, (tag) => {
    const x = Number(attribute(tag, "x"));
    if (tag.includes("text-anchor=") || !(x > (first.x + last.x) / 2)) return tag;
    const moved = x - 8;
    return tag
      .replace(' x="' + x + '"', ' text-anchor="end" x="' + moved + '"')
      .replace("transform-origin:" + x + "px", "transform-origin:" + moved + "px");
  });
};

/** Refine the server's estimates with the loaded font. Keep the SVG, focus and inspection coordinates intact. */
export function fitLineLabels(host: HTMLElement) {
  const box = host.querySelector<HTMLElement>(".k2b-chart__svg[data-stretch]");
  const svg = box?.querySelector("svg");
  if (!box || !svg || !host.closest(".k2-ui") || typeof ResizeObserver === "undefined") return () => {};
  const values = [...svg.querySelectorAll<SVGTextElement>(".stdlib-chart-grid + text.stdlib-chart-tick-label")];
  const dates = [...svg.querySelectorAll<SVGTextElement>("[data-x-tick]")];
  const fit = () => {
    if (!svg.isConnected || !box.clientWidth) return;
    if (values.length) {
      const room = Math.ceil(Math.max(...values.map((tick) => tick.getComputedTextLength()))) + 12;
      if (!svg.hasAttribute("data-line-axis-room")) {
        const fraction = (Number(values[0]!.getAttribute("x")) + 6) / svg.viewBox.baseVal.width;
        svg.setAttribute("data-line-axis-room", "true");
        svg.style.setProperty("--k2b-line-axis-fraction", String(fraction));
        svg.style.setProperty("--k2b-line-axis-expand", String(1 / (1 - fraction)));
      }
      svg.style.setProperty("--k2b-line-label-room", Math.min(room, box.clientWidth / 2) + "px");
    }
    const bounds = box.getBoundingClientRect();
    const rects = dates.map((tick) => tick.getBoundingClientRect());
    // Keep both ends when they fit. Thin the inner ticks in pairs until every surviving date clears its neighbours.
    let step = 1;
    const last = rects.length - 1;
    while (step < last) {
      let right = rects[0]!.right;
      let fits = true;
      for (let i = step; i < last; i += step) {
        if (rects[i]!.left < right + 8 || rects[i]!.right > rects[last]!.left - 8) {
          fits = false;
          break;
        }
        right = rects[i]!.right;
      }
      if (fits) break;
      step *= 2;
    }
    dates.forEach((tick, i) => {
      const rect = rects[i]!;
      const hidden =
        (i !== 0 && (i === last ? rect.left < rects[0]!.right + 8 : i % step !== 0)) ||
        rect.left < bounds.left - 1 ||
        rect.right > bounds.right + 1;
      tick.toggleAttribute("data-tick-hidden", hidden);
    });
  };
  const observer = new ResizeObserver(fit);
  observer.observe(box);
  document.fonts?.addEventListener("loadingdone", fit);
  fit();
  return () => {
    observer.disconnect();
    document.fonts?.removeEventListener("loadingdone", fit);
  };
}
