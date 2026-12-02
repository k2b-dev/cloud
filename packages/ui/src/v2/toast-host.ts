import type { ShowToast, ToastOptions } from "./toast";

/**
 * The page's toaster is found through the page, not through a module: every island bundles its own copy of
 * `@k2b/ui`, and a module-level registry would also be shared by all requests on a server. `Toasts` puts its `show`
 * on its region's element under this key.
 */
export const hostKey = Symbol.for("k2b.ui.v2.toaster");

export const pageToaster = (): ShowToast | undefined => {
  const host = document.querySelector("[data-k2-toaster]");
  const show: unknown = host ? Reflect.get(host, hostKey) : undefined;
  if (typeof show !== "function") return undefined;
  return Object.assign((message: string, options?: ToastOptions) => String(Reflect.apply(show, undefined, [message, options])), {
    dismiss: (id: string) => {
      const dismiss: unknown = Reflect.get(show, "dismiss");
      if (typeof dismiss === "function") Reflect.apply(dismiss, undefined, [id]);
    },
  });
};
