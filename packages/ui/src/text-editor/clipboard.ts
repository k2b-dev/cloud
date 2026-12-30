/** What loads after the first part of the editor: as soon as a text has a table, or with the first focus. */
export type Deferred = typeof import("./deferred");
let parts: Deferred | undefined;
let loading: Promise<void> | undefined;
export const deferredParts = () => parts;
export const loadDeferredParts = (): Promise<void> =>
  (loading ??= import("./deferred").then(
    (module) => {
      parts = module;
    },
    (error: unknown) => {
      loading = undefined;
      throw error;
    },
  ));
