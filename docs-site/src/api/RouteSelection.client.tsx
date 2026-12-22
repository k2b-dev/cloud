import { onCleanup, onMount } from "solid-js";

/** Enhance ordinary deep links. One panel follows the expanded row, also in keyboard order. */
export default function RouteSelection() {
  onMount(() => {
    const list = document.querySelector<HTMLElement>(".api-list");
    const status = list?.querySelector<HTMLElement>(".api-status");
    const pane = list?.querySelector<HTMLElement>(".api-pane");
    const detail = pane?.querySelector<HTMLElement>(".api-detail");
    const body = pane?.querySelector<HTMLElement>(".api-content");
    const close = pane?.querySelector<HTMLAnchorElement>(".api-close");
    const method = list?.querySelector<HTMLSelectElement>(".api-search select");
    const filter = () => method?.form?.requestSubmit();
    method?.addEventListener("change", filter);
    onCleanup(() => method?.removeEventListener("change", filter));
    if (!list || !status || !pane || !detail || !body || !close) return;

    let current = list.querySelector<HTMLAnchorElement>('.api-row[aria-expanded="true"]');
    let request: AbortController | undefined;
    function reveal(row: HTMLAnchorElement) {
      const rect = row.getBoundingClientRect();
      if (rect.top < 72 || rect.bottom > innerHeight - 100) row.scrollIntoView({ block: "start" });
    }
    const select = async (row: HTMLAnchorElement | null) => {
      request?.abort();
      const anchor = row ?? current;
      const before = anchor?.getBoundingClientRect().top;
      current?.setAttribute("aria-expanded", "false");
      current = row;
      pane.hidden = !row;
      if (row) {
        const group = row.closest("details");
        if (group) group.open = true;
        row.setAttribute("aria-expanded", "true");
        row.after(pane);
        detail.scrollTop = 0;
        status.textContent = "Loading details…";
        body.textContent = status.textContent;
      } else {
        status.textContent = "";
        body.replaceChildren();
      }
      // A long list reflows when the second column opens. Keep the chosen row under the pointer.
      if (anchor && before !== undefined) window.scrollBy(0, anchor.getBoundingClientRect().top - before);
      if (!row) return;
      reveal(row);
      const controller = new AbortController();
      request = controller;
      const url = new URL(row.href);
      const query = new URLSearchParams({ op: url.searchParams.get("op") ?? "" });
      try {
        const response = await fetch(`/api/reference/${row.dataset.app}?${query}`, { signal: controller.signal });
        if (!response.ok) throw new Error("Missing operation");
        const html = await response.text();
        if (controller.signal.aborted) return;
        body.innerHTML = html;
        status.textContent = `Details loaded for ${query.get("op")}.`;
      } catch {
        if (controller.signal.aborted) return;
        const retry = document.createElement("button");
        retry.type = "button";
        retry.textContent = "Try again";
        retry.onclick = () => void select(row);
        status.textContent = "Could not load details. Try again.";
        body.replaceChildren("Could not load details. ", retry);
      }
    };
    const activate = (row: HTMLAnchorElement | null) => {
      const active = row === current ? null : row;
      history.pushState(null, "", active?.href ?? close.href);
      (active ?? current)?.focus({ preventScroll: true });
      void select(active);
    };
    const timers = new Map<HTMLButtonElement, ReturnType<typeof setTimeout>>();
    const copyText = async (button: HTMLButtonElement) => {
      const path = button.parentElement?.querySelector("code");
      const label = button.getAttribute("aria-label") ?? "Copy";
      const name = label === "Copy path" ? "Path" : label.slice(5);
      if (!path || button.disabled) return;
      clearTimeout(timers.get(button));
      delete button.dataset.copied;
      button.disabled = true;
      try {
        await navigator.clipboard.writeText(path.textContent ?? "");
        if (!button.isConnected) return;
        button.dataset.copied = "true";
        status.textContent = `${name} copied.`;
        button.title = "Copied";
      } catch {
        if (!button.isConnected) return;
        window.getSelection()?.selectAllChildren(path);
        status.textContent = `${name} selected. Copy it with your keyboard or device menu.`;
        button.title = "Copy selected text";
      } finally {
        button.disabled = false;
        if (button.isConnected) {
          timers.set(
            button,
            setTimeout(() => {
              timers.delete(button);
              delete button.dataset.copied;
              button.title = label;
            }, 2000),
          );
        }
      }
    };
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (!(event.target instanceof Element)) return;
      const copy = event.target.closest<HTMLButtonElement>(".api-copy");
      if (copy) return void copyText(copy);
      const link = event.target.closest<HTMLAnchorElement>(".api-row, .api-close");
      if (!link) return;
      event.preventDefault();
      activate(link === close ? null : link);
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === " " && event.target instanceof HTMLAnchorElement && event.target.matches(".api-row")) {
        event.preventDefault();
        if (!event.repeat) activate(event.target);
      } else if (event.key === "Escape" && current && !(event.target instanceof Element && event.target.closest(".api-search"))) {
        event.preventDefault();
        activate(null);
      }
    };
    const restore = () => {
      const params = new URLSearchParams(location.search);
      const owner = list.dataset.app ?? params.get("app");
      const key = params.get("op");
      const target = Array.from(list.querySelectorAll<HTMLAnchorElement>(".api-row")).find(
        (row) => row.dataset.app === owner && new URL(row.href).searchParams.get("op") === key,
      );
      void select(target ?? null);
    };
    list.addEventListener("click", click);
    list.addEventListener("keydown", keydown);
    window.addEventListener("popstate", restore);
    if (current && !location.hash) reveal(current);
    list.dataset.ready = "true";
    onCleanup(() => {
      for (const timer of timers.values()) clearTimeout(timer);
      request?.abort();
      list.removeEventListener("click", click);
      list.removeEventListener("keydown", keydown);
      window.removeEventListener("popstate", restore);
    });
  });
  return null;
}
