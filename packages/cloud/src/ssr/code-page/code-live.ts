import { i18n } from "@k2b/stdlib";
import { toast } from "@k2b/ui";
import { liveConnection } from "../../browser/live";
import { reloadOnce } from "../../browser/reload";
import { CodeRunEventSchema } from "../../code/live-events";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: { stoppedTitle: "Run updates stopped", stopped: "Reload to see the current state.", reload: "Reload" },
    de: {
      stoppedTitle: "Lauf-Updates angehalten",
      stopped: "Lade die Seite neu, um den aktuellen Stand zu sehen.",
      reload: "Neu laden",
    },
  },
});

/** Subscribe before loading the initial run snapshot. Return the disposer to the island's cleanup. */
export function followCodeRuns(
  codeId: string,
  onRun: (event: {
    runId: string;
    state: "queued" | "running" | "succeeded" | "failed" | "cancelled" | "skipped";
    at: string;
    entrypoint?: string;
    createdAt?: string;
  }) => void,
  onResync?: () => void | Promise<void>,
  /** The live position the page's snapshot belongs to; without it the page refreshes once after admission. */
  cursor: string | null = null,
): () => void {
  let stopped = false;
  const recover = () => {
    if (stopped) return;
    if (reloadOnce(`code:live:${codeId}`)) return;
    const t = messages.resolve([document.documentElement.lang || "en"]).t;
    toast(t.stopped, { title: t.stoppedTitle, duration: 0, action: { label: t.reload, onClick: () => window.location.reload() } });
  };
  const refresh = async () => {
    if (onResync) await onResync();
    else recover();
  };
  let admitted = false;
  const subscription = liveConnection("/api/ai/live").subscribe(
    "code",
    { codeId },
    {
      cursor,
      parse: (data) => CodeRunEventSchema.parse(data),
      apply: async (events) => {
        for (const { data } of events) {
          if (stopped) return;
          onRun({
            runId: data.runId,
            state: data.state,
            at: data.at,
            ...(data.entrypoint ? { entrypoint: data.entrypoint } : {}),
            ...(data.createdAt ? { createdAt: data.createdAt } : {}),
          });
        }
      },
      resync: refresh,
      caughtUp: (caughtUp) => {
        if (!caughtUp || admitted) return;
        admitted = true;
        // No SSR cursor: cover changes between the page snapshot and subscription admission once.
        if (cursor === null && onResync) void refresh().catch(recover);
      },
      revoked: recover,
      unavailable: recover,
    },
  );
  return () => {
    stopped = true;
    subscription.close();
  };
}
