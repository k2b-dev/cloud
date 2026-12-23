import type { JSX } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../intl/locale";

export const locale = (host: Element) => host.closest("[lang]")?.getAttribute("lang") || navigator.language || "en";
export const german = (host: Element) => /^de\b/i.test(locale(host));
export const emit = (host: Element, name: string, detail?: unknown) =>
  host.dispatchEvent(new CustomEvent(name, { bubbles: true, composed: true, detail }));

/** Keep the author's nodes, including listeners and form values, through moves and reconnects. */
export function elementHost() {
  return class extends HTMLElement {
    static observedAttributes = [
      "label",
      "aria-label",
      "title",
      "lang",
      "placeholder",
      "value",
      "name",
      "multiple",
      "disabled",
      "required",
      "time-zone",
      "accept",
      "single",
      "max-size",
      "currency",
      "open",
      "kind",
      "searchable",
      "sortable",
      "hint",
      "data",
    ];
    source: Node[] = [];
    disposeView?: () => void;
    queued = false;
    get label() {
      return this.getAttribute("label") ?? this.getAttribute("aria-label") ?? "";
    }
    connectedCallback() {
      this.schedule();
    }
    disconnectedCallback() {
      document.removeEventListener("DOMContentLoaded", this.schedule);
      this.unmount();
    }
    attributeChangedCallback(_name?: string) {
      this.schedule();
    }
    schedule = () => {
      if (!this.isConnected || this.queued) return;
      // The parser may still be adding options or the rows of an HTML table.
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", this.schedule, { once: true });
        return;
      }
      this.queued = true;
      queueMicrotask(() => {
        this.queued = false;
        if (!this.isConnected) return;
        this.unmount();
        this.source = Array.from(this.childNodes);
        this.replaceChildren();
        const mount = document.createElement("div");
        this.append(mount);
        try {
          this.disposeView = render(() => <LocaleProvider locale={locale(this)}>{this.view()}</LocaleProvider>, mount);
        } catch (error) {
          this.replaceChildren(...this.source);
          const message = document.createElement("span");
          message.setAttribute("role", "alert");
          message.textContent = german(this) ? "Anzeige nicht möglich." : "Cannot display this content.";
          this.append(message);
          this.disposeView = () => message.remove();
          emit(this, "k2-error", error);
        }
      });
    };
    unmount() {
      if (!this.disposeView) return;
      this.disposeView();
      this.disposeView = undefined;
      this.replaceChildren(...this.source);
    }
    view(): JSX.Element {
      return null;
    }
    get text() {
      return this.source
        .map((node) => node.textContent)
        .join("")
        .trim();
    }
    get items() {
      return this.source.filter((node): node is HTMLElement => node instanceof HTMLElement);
    }
  };
}
