import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Button, Chip, confirm, Inline, useToast } from "@k2b/ui/v2";
import { createSignal, onCleanup, Show } from "solid-js";
import { z } from "zod";
import { gatewayOpsMessages } from "../../../messages";
import { syncApiClient } from "../client";
import { syncOpsMessages } from "../ops-messages";

type Props = { appId: string; schedulerId: string; scheduleId: string; lastRunId?: string | null };
const acceptedSchema = z.object({ runId: z.string() });
const outcomeSchema = z.object({ completed: z.boolean(), error: z.string().nullable() });
const errorSchema = z.object({ message: z.string() });

/**
 * "Run now" for one schedule: asks, starts one durable manual run (a repeated press after an unclear answer reuses its
 * request ID, so the run is not started twice), then reads its outcome once. Nothing polls.
 */
export default function RunNow(props: Props) {
  const locale = useLocale();
  const t = () => gatewayOpsMessages.resolve([locale()]).t;
  const o = () => syncOpsMessages.resolve([locale()]).t;
  const toast = useToast();
  const [runId, setRunId] = createSignal(props.lastRunId ?? null);
  const [outcome, setOutcome] = createSignal<z.infer<typeof outcomeSchema> | null>(null);
  const [requestId, setRequestId] = createSignal<string | null>(null);
  const param = () => ({ app: props.appId, scheduler: props.schedulerId, id: props.scheduleId });

  const check = mutation.create({
    mutation: async (id: string, { abortSignal }) => {
      const response = await syncApiClient.schedules[":app"][":scheduler"][":id"].runs[":runId"].$get(
        { param: { ...param(), runId: id }, query: { timeoutMs: "5000" } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(o().checkFailed);
      const result = outcomeSchema.parse(await response.json());
      if (abortSignal.aborted) return;
      setOutcome(result);
      if (result.error) toast(result.error, { status: "bad" });
    },
  });
  const start = mutation.create({
    mutation: async (intentId: string, { abortSignal }) => {
      const response = await syncApiClient.schedules[":app"][":scheduler"][":id"]["run-now"].$post(
        { param: param(), json: { requestId: intentId } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) {
        const body = errorSchema.safeParse(await response.json().catch(() => null));
        throw new Error(body.success ? body.data.message : t().syncRunNowFailed);
      }
      const result = acceptedSchema.parse(await response.json());
      if (abortSignal.aborted) return;
      setRequestId(null);
      setRunId(result.runId);
      setOutcome({ completed: false, error: null });
      toast(t().syncRunAccepted({ scheduleId: props.scheduleId, runId: result.runId }), { status: "ok" });
      // Acceptance and the outcome read are separate: a failed check must never retry the accepted command.
      await check.mutate(result.runId);
    },
  });
  // A row that leaves the page ends its calls; nothing they find out later starts a read or says anything.
  let left = false;
  onCleanup(() => {
    left = true;
    start.abort();
    check.abort();
  });
  const run = async () => {
    if (!(await confirm({ title: t().runNow, description: o().confirmRun, confirm: t().runNow })) || left) return;
    const intentId = requestId() ?? crypto.randomUUID();
    setRequestId(intentId);
    return start.mutate(intentId);
  };

  const state = () => {
    const value = outcome();
    if (requestId() && !start.loading()) return <Chip status="warn">{o().acceptUnclear}</Chip>;
    if (!value) return null;
    if (value.error) return <Chip status="bad">{o().failed}</Chip>;
    return value.completed ? <Chip status="ok">{o().completed}</Chip> : <Chip>{o().pending}</Chip>;
  };
  return (
    <Inline wrap>
      {state()}
      <Show when={runId()}>
        <Button
          variant="text"
          mutation={check}
          disabled={start.loading()}
          failed={(error) => error.message}
          action={() => {
            const id = runId();
            if (id) return check.mutate(id);
          }}
        >
          {o().check}
        </Button>
      </Show>
      <Button variant="text" mutation={start} disabled={check.loading()} failed={(error) => error.message} action={() => void run()}>
        {t().runNow}
      </Button>
    </Inline>
  );
}
