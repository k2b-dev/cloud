import { apiClient } from "../../../api/client";
import { notebookWorkspaceMessages } from "../../[id]/messages";

type Target = { noteId: string; anchor?: string };

/** One lifetime per selected completion or active link. Never prefetch the suggestion list. */
export function notePreview(id: string, target: Target, locale?: string) {
  const { t } = notebookWorkspaceMessages.resolve(locale ? [locale] : []);
  const dom = document.createElement("div");
  dom.className = "notebook-link-preview";
  dom.setAttribute("role", "status");
  dom.textContent = t.notePreviewLoading;
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(async () => {
    try {
      const result = await apiClient[":id"].notes[":noteId"].excerpt.$get(
        { param: { id, noteId: target.noteId }, query: target.anchor ? { anchor: target.anchor } : {} },
        { init: { signal } },
      );
      if (!result.ok) throw new Error();
      const { title, section, text } = await result.json();
      if (signal.aborted) return;
      const name = document.createElement("strong");
      name.textContent = title;
      const icon = document.createElement("i");
      icon.className = "ti ti-note";
      icon.setAttribute("aria-hidden", "true");
      name.prepend(icon);
      dom.replaceChildren(name);
      if (section) {
        const heading = document.createElement("b");
        heading.textContent = section;
        dom.append(heading);
      }
      const body = document.createElement("span");
      body.textContent = text || t.notePreviewEmpty;
      dom.append(body);
    } catch {
      if (!signal.aborted) dom.textContent = t.notePreviewFailed;
    }
  }, 250);
  return {
    dom,
    destroy() {
      clearTimeout(timer);
      controller.abort();
    },
  };
}

/** Book renders anchors on the server. Editor widgets expose the same resolved address. */
export function followNoteLinks(root: HTMLElement, id: string, locale: string) {
  let active: HTMLElement | undefined;
  let card: ReturnType<typeof notePreview> | undefined;
  let delay: ReturnType<typeof setTimeout> | undefined;
  const close = () => {
    clearTimeout(delay);
    card?.destroy();
    card?.dom.remove();
    card = undefined;
    active = undefined;
  };
  const leave = () => {
    clearTimeout(delay);
    delay = setTimeout(close, 150);
  };
  const show = (event: Event) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLElement>("a[href], [data-note-href]") : null;
    if (!link) return;
    if (active === link) {
      clearTimeout(delay);
      return;
    }
    close();
    const href = link.dataset.noteHref ?? link.getAttribute("href");
    if (!href || !URL.canParse(href, location.href)) return;
    const url = new URL(href, location.href);
    const match = /^\/app\/notebooks\/([^/]+)\/notes\/([A-Za-z0-9]{6})$/.exec(url.pathname);
    if (url.origin !== location.origin || !match || match[1] !== id) return;
    active = link;
    display({ noteId: match[2]!, anchor: url.hash.slice(1) }, link.getBoundingClientRect());
  };
  type Box = { top: number; left: number; bottom: number };
  const place = (dom: HTMLElement, box: Box) => {
    dom.style.left = Math.max(8, Math.min(box.left, document.documentElement.clientWidth - dom.offsetWidth - 8)) + "px";
    const above = box.bottom + 180 > window.innerHeight && box.top > 180;
    dom.style.bottom = above ? window.innerHeight - box.top + 6 + "px" : "";
    dom.style.top = above ? "" : box.bottom + 6 + "px";
  };
  const display = (target: Target, box: Box) => {
    card = notePreview(id, target, locale);
    const { dom } = card;
    dom.classList.add("notebook-link-preview--floating");
    dom.onpointerenter = () => clearTimeout(delay);
    dom.onpointerleave = leave;
    document.body.append(dom);
    place(dom, box);
  };
  // The browser scrolls a link into view as it takes the focus, at once or a little later, so the card of a focused link
  // goes with it while the link shows. The pointer's card closes: the link has left it.
  const scrolled = () => {
    if (!card || !active || active !== document.activeElement) return close();
    const box = active.getBoundingClientRect();
    if (box.bottom < 0 || box.top > window.innerHeight) close();
    else place(card.dom, box);
  };
  const out = (event: Event) => {
    if (active && event.target instanceof Node && active.contains(event.target)) leave();
  };
  const key = (event: KeyboardEvent) => {
    if (event.key !== "F2") close();
  };
  const controller = new AbortController();
  const { signal } = controller;
  for (const name of ["pointerover", "focusin"]) root.addEventListener(name, show, { signal });
  for (const name of ["pointerout", "focusout"]) root.addEventListener(name, out, { signal });
  document.addEventListener("keydown", key, { signal });
  document.addEventListener("pointerdown", close, { signal });
  window.addEventListener("resize", close, { signal });
  window.addEventListener("scroll", scrolled, { signal, capture: true });
  return {
    display,
    close,
    destroy() {
      close();
      controller.abort();
    },
  };
}
