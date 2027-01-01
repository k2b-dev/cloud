import { onCleanup } from "solid-js";

type Box = { left: number; top: number; right: number; bottom: number };

/** A table may scroll in its pane, horizontally in a nested scroller, or in the page itself. */
function boundsOf(row: HTMLElement, phone: boolean): Box {
  const view = window.visualViewport;
  const left = view?.offsetLeft ?? 0;
  const top = view?.offsetTop ?? 0;
  const area = { left, top, right: left + (view?.width ?? innerWidth), bottom: top + (view?.height ?? innerHeight) };
  for (let node = row.parentElement; node && node !== document.body; node = node.parentElement) {
    const css = getComputedStyle(node);
    if (css.overflowX === "visible" && css.overflowY === "visible") continue;
    const rect = node.getBoundingClientRect();
    if (css.overflowX !== "visible") {
      area.left = Math.max(area.left, rect.left + node.clientLeft);
      area.right = Math.min(area.right, rect.left + node.clientLeft + node.clientWidth);
    }
    if (css.overflowY !== "visible") {
      area.top = Math.max(area.top, rect.top + node.clientTop);
      area.bottom = Math.min(area.bottom, rect.top + node.clientTop + node.clientHeight);
    }
  }
  // The row reserves the actual column and group heights for reveal, including a phone's group without
  // column titles. An editor following a row out of view must leave the same headings accessible.
  const head = phone ? undefined : row.closest("table")?.querySelector(":scope > thead:not([data-hidden])")?.getBoundingClientRect();
  if (head) area.top = Math.max(area.top, head.top);
  // The headings already stand under a search that stays above them; the row's reserve counts that search once more.
  const style = getComputedStyle(row);
  const search = head ? parseFloat(style.getPropertyValue("--k2-list-top")) || 0 : 0;
  area.top += Math.max(parseFloat(style.scrollMarginTop) - search, head?.height ?? 0);
  return area;
}

const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(x, max));

/** Keep the input in the top layer. The table keeps its own widths, heights, scroll range and sticky headings. */
export function watchCell(
  layer: HTMLDivElement,
  locate: () => { row: HTMLElement; cell: HTMLElement; phone: boolean } | undefined,
  onPhone: (phone: boolean) => void,
) {
  const measure = document.createElement("canvas").getContext("2d");
  let previous: HTMLElement | undefined;
  let previousCell: HTMLElement | undefined;
  let frame = 0;
  const update = () => {
    frame = 0;
    const anchor = locate();
    if (previous !== anchor?.row || previousCell !== anchor?.cell) {
      previousCell?.removeAttribute("data-editing");
      if (previous) resize.unobserve(previous);
      if (previousCell) resize.unobserve(previousCell);
      previous = anchor?.row;
      previousCell = anchor?.cell;
      if (previous) resize.observe(previous);
      if (previousCell) {
        resize.observe(previousCell);
        previousCell.setAttribute("data-editing", "");
      }
    }
    if (!anchor) return;
    const { cell, row, phone } = anchor;
    onPhone(phone);
    const rect = cell.getBoundingClientRect();
    const area = boundsOf(row, phone);
    const available = area.right - area.left;
    if (available < 1 || area.bottom <= area.top) return;
    const inset = phone ? 13 : parseFloat(getComputedStyle(cell).paddingLeft) || 12;
    const height = phone ? Math.max(46, rect.height - 10) : rect.height;
    const coarse = matchMedia("(any-pointer:coarse)").matches;
    const text = layer.querySelector("textarea");
    let width = rect.width;
    if (!phone && text && measure) {
      const css = getComputedStyle(text);
      measure.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
      let widest = 0;
      for (const line of text.value.split(/\r?\n/)) {
        widest = Math.max(widest, measure.measureText(line).width);
        if (widest >= 488) break;
      }
      width = Math.max(width, Math.min(488, Math.ceil(widest) + inset + (coarse ? 99 : 83)));
    } else if (!text && layer.querySelector("[aria-haspopup]")) width = Math.max(width, coarse ? 228 : 200);
    width = Math.min(available, width);
    const edge = clamp(rect.left, area.left, area.right - width);
    layer.style.width = `${width}px`;
    layer.style.left = `${edge}px`;
    layer.style.setProperty("--k2-cell-height", `${height}px`);
    layer.style.setProperty("--k2-cell-inset", `${inset}px`);
    if (text) {
      const scroll = text.scrollTop;
      // Measure with the same inset every time. Measuring the previous layout would alternate
      // between centred and wrapped padding on each ResizeObserver notification.
      layer.setAttribute("data-wrapped", "");
      layer.style.setProperty("--k2-edit-height", "1px");
      const natural = text.scrollHeight;
      const style = getComputedStyle(text);
      const single = parseFloat(style.lineHeight) + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      let tall = height;
      if (natural > height + 1) {
        const limit = Math.max(138, height);
        // Where possible the editor ends on a row boundary. Never count a virtual spacer as a row.
        for (let next = row.nextElementSibling; next && tall < natural; next = next.nextElementSibling) {
          const until = next.getBoundingClientRect().bottom - rect.top;
          if (until > limit || next.matches(".k2-virtual-gap")) break;
          tall = Math.max(tall, until);
        }
        if (tall === height) tall = Math.min(limit, natural);
      }
      layer.toggleAttribute("data-wrapped", natural > single + 1 || text.value.includes("\n"));
      layer.style.setProperty("--k2-edit-height", `${tall}px`);
      text.scrollTop = scroll;
    }
    const fields = layer.querySelector<HTMLElement>(".k2-cell-fields");
    const top = clamp(rect.top - (fields?.offsetHeight ?? 0), area.top, area.bottom - layer.offsetHeight);
    layer.style.top = `${top}px`;
    const note = layer.querySelector<HTMLElement>(".k2-cell-note");
    if (note) {
      note.style.maxWidth = `${available}px`;
      note.style.left = `${Math.min(0, area.right - edge - note.offsetWidth)}px`;
      const below = area.bottom - top - layer.offsetHeight;
      const above = top - area.top;
      note.style.maxHeight = `${Math.max(44, above, below)}px`;
      note.toggleAttribute("data-above", below < note.scrollHeight && above > below);
    }
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };
  const resize = new ResizeObserver(schedule);
  resize.observe(layer);
  window.addEventListener("scroll", schedule, true);
  window.addEventListener("resize", schedule);
  window.visualViewport?.addEventListener("resize", schedule);
  window.visualViewport?.addEventListener("scroll", schedule);
  onCleanup(() => {
    previousCell?.removeAttribute("data-editing");
    resize.disconnect();
    window.removeEventListener("scroll", schedule, true);
    window.removeEventListener("resize", schedule);
    window.visualViewport?.removeEventListener("resize", schedule);
    window.visualViewport?.removeEventListener("scroll", schedule);
    cancelAnimationFrame(frame);
  });
  update();
  return schedule;
}
