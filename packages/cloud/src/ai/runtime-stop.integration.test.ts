import { expect, spyOn } from "bun:test";
import { atDelivery } from "../../../../scripts/fixtures/nats-delivery";
import { getProcessNats } from "../../../../scripts/fixtures/platform";
import { testFor } from "../../../../scripts/fixtures/test-infra";
import { startProcessSync } from "../_internal/process-sync";
import { processQuiesce } from "../services/runtime-quiesce";
import { enqueueExistingAiTurn, startAiRuntime } from "./runtime";
import { aiConversations } from "./store";

/** How the worker stops, and how the next one starts. */
const stops = {
  "for a shutdown": {
    stop: (runtime: { stop(): void }) => runtime.stop(),
    start: (runtime: { stop(): void }) => {
      runtime.stop = startAiRuntime();
    },
  },
  "for maintenance": {
    stop: () => void processQuiesce.quiesce(),
    start: () => void processQuiesce.resume(),
  },
};

for (const [reason, { stop, start }] of Object.entries(stops)) {
  testFor("database", "nats")(
    `a turn that a worker has received but not begun when it stops ${reason} goes to the next worker at once`,
    async () => {
      const sync = await startProcessSync({ application: "ai-stop-fixture" });
      const turn = { conversationId: crypto.randomUUID(), turnId: crypto.randomUUID() };
      const claimed = Promise.withResolvers<"stopped worker" | "next worker">();
      let restarted = false;
      // The worker that begins a turn claims it first; without a claim the turn ends there.
      const claim = spyOn(aiConversations, "claimTurn").mockImplementation(async ({ turnId }) => {
        if (turnId === turn.turnId) claimed.resolve(restarted ? "next worker" : "stopped worker");
        return null;
      });
      const received = Promise.withResolvers<void>();
      const runtime = { stop: () => {} };
      const unwatch = atDelivery(
        getProcessNats(),
        (message) => message.string().includes(turn.turnId),
        () => {
          stop(runtime);
          received.resolve();
        },
      );
      try {
        runtime.stop = startAiRuntime();
        await enqueueExistingAiTurn(turn);
        await received.promise;
        // The stopped worker has handed the turn back once it ended.
        await processQuiesce.drainStopped(10_000);
        while (processQuiesce.inFlight() > 0) await Bun.sleep(5);
        restarted = true;
        start(runtime);
        // Without the hand-over, NATS delivers the turn again only after 45 seconds.
        expect(await claimed.promise).toBe("next worker");
      } finally {
        unwatch();
        await processQuiesce.resume();
        runtime.stop();
        await sync.stop();
        claim.mockRestore();
      }
    },
    20_000,
  );
}
