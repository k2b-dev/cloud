import { coreClient } from "@k2b/cloud/clients/core";
import { i18n } from "@k2b/stdlib";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { useToast } from "@k2b/ui/v2";
import { adminToasts } from "./toasts";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      settings: "Clear settings cache",
      announcements: "Clear announcement cache",
    },
    de: {
      settings: "Einstellungen-Cache leeren",
      announcements: "Ankündigungen-Cache leeren",
    },
  },
});

/**
 * The deed that clears the shared cache of settings or announcements, for a screen's own place of deeds (a menu entry or
 * a button); the toast reports the outcome and offers a retry. Saving clears the cache by itself, so the deed stands
 * quietly where the screen keeps its rarer deeds, never as a section of its own that explains the cache.
 */
export function useClearCache(area: "settings" | "announcements") {
  const locale = useLocale();
  const n = () => adminToasts.resolve([locale()]).t;
  const toast = useToast();
  const clearMutation = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      const client = coreClient.admin.core;
      const response =
        area === "settings"
          ? await client.settings.cache.$delete({}, { init: { signal: abortSignal } })
          : await client.announcements.cache.$delete({}, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(n().cacheNotCleared);
      toast(n().cacheCleared, { status: "ok" });
    },
    onError: (_error, _context, run) => toast(n().cacheNotCleared, { status: "bad", retry: () => void run.retry() }),
  });
  return {
    label: () => messages.resolve([locale()]).t[area],
    busy: () => clearMutation.loading(),
    clear: () => void clearMutation.mutate(),
  };
}
