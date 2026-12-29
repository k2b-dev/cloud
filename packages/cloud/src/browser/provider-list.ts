import { createSignal } from "solid-js";
import { FileProviderError } from "./file-provider-error";
import type { FileProviderSource } from "./file-providers";

/** The catalog refuses the caller, such as a visitor of a public page or a session that has just expired. */
const refused = (error: unknown) => error instanceof FileProviderError && (error.status === 401 || error.status === 403);

/**
 * One page's file providers, shared by choosing and saving: the list is loaded once and kept; a failed load is tried
 * again on the next request. A caller the catalog refuses has no providers for now, and the next request asks again,
 * because a renewed session may see them. `known` is the list once it arrived, and reactive.
 *
 * `refresh` reads the catalog again behind a kept list, once per dialog: the kept list shows at once, and the answer
 * replaces it when it arrives. A failed refresh keeps the list; a refusal empties it.
 */
export const createProviderList = (loadProviders: (signal?: AbortSignal) => Promise<FileProviderSource[]>) => {
  let request: Promise<readonly FileProviderSource[]> | undefined;
  let refreshing: Promise<readonly FileProviderSource[]> | undefined;
  const [known, setKnown] = createSignal<readonly FileProviderSource[] | undefined>(undefined);
  /** A `signal` stops a load this call starts, such as a dialog's that closed; a load already running continues. */
  const providers = (signal?: AbortSignal): Promise<readonly FileProviderSource[]> => {
    if (request) return request;
    // A load that its dialog stopped answers nobody else: the next dialog starts one of its own.
    const stopped = () => {
      if (request === started) request = undefined;
    };
    signal?.addEventListener("abort", stopped, { once: true });
    const started: Promise<readonly FileProviderSource[]> = loadProviders(signal).then(
      (list) => {
        signal?.removeEventListener("abort", stopped);
        setKnown(list);
        return list;
      },
      (error: unknown) => {
        stopped();
        if (!refused(error)) throw error;
        setKnown([]);
        return [];
      },
    );
    request = started;
    return started;
  };
  const refresh = (signal?: AbortSignal): Promise<readonly FileProviderSource[]> => {
    const kept = known();
    if (!request || kept === undefined) return providers(signal);
    refreshing ??= loadProviders(signal)
      .then(
        (list) => {
          setKnown(list);
          return list;
        },
        (error: unknown) => {
          if (!refused(error)) return kept;
          setKnown([]);
          return undefined;
        },
      )
      .then((list) => {
        // Like a first load, a refusal keeps no request, so the next one asks again.
        request = list && Promise.resolve(list);
        refreshing = undefined;
        return list ?? [];
      });
    return refreshing;
  };
  return {
    providers,
    refresh,
    known,
    /** Whether a load is running or kept; only a refusal or a failure leaves none behind. */
    requested: () => request !== undefined,
    prefetch: () => void providers().catch(() => undefined),
  };
};

export type ProviderList = ReturnType<typeof createProviderList>;
