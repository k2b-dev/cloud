import { type ShowToast, showDetachedToast, type ToastOptions } from "../v2/toast";
import { confirm, dialogElement, prompt } from "./dialogs";
import { fieldElement, fieldNames } from "./fields";
import { tableElement } from "./table";
import { chartElement, copyElement, disclosureElement, menuElement, tabsElement } from "./widgets";

export type { PromptOptions } from "./dialogs";
export type { ChartPoint } from "./widgets";

const toaster: { show?: ShowToast } = {};
export const ui = {
  confirm,
  prompt,
  toast: (message: string, options: ToastOptions = {}) => showDetachedToast(message, options, toaster),
  dismiss: (id: string) => toaster.show?.dismiss(id),
};

/** Explicit registration for module consumers. Importing the module on the server has no DOM effects. */
export function registerElements() {
  const define = (name: string, make: () => CustomElementConstructor) => {
    if (!customElements.get(name)) customElements.define(name, make());
  };
  for (const name of fieldNames) define(name, fieldElement);
  define("k2-table", tableElement);
  define("k2-chart", chartElement);
  define("k2-dialog", dialogElement);
  define("k2-menu", menuElement);
  define("k2-tabs", tabsElement);
  define("k2-disclosure", disclosureElement);
  define("k2-copy", copyElement);
  return ui;
}
