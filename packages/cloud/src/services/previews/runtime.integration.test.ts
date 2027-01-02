import { expect, spyOn } from "bun:test";
import { atDelivery } from "../../../../../scripts/fixtures/nats-delivery";
import { getProcessNats } from "../../../../../scripts/fixtures/platform";
import { testFor } from "../../../../../scripts/fixtures/test-infra";
import * as identity from "../../_internal/process-identity";
import { startProcessSync } from "../../_internal/process-sync";
import * as previews from "./index";
import { startPreviewsRuntime } from "./runtime";
import { createPreviewsService } from "./service";
import * as store from "./store";
import type { PreviewSource } from "./types";

testFor("nats")(
  "a preview job that a stopping worker has received but not begun is done by the next worker",
  async () => {
    const source: PreviewSource = { key: "base:object", revision: "r1", name: "file.png", size: 100, locator: "opaque" };
    const made = Promise.withResolvers<PreviewSource>();
    let submit: Parameters<typeof previews.setPreviewSubmit>[0] = async () => {};
    const service = {
      ...createPreviewsService({} as Parameters<typeof createPreviewsService>[0]),
      // Like the real service, which makes nothing once the application stops.
      work: async (input: PreviewSource, signal: AbortSignal) => {
        if (!signal.aborted) made.resolve(input);
      },
    };
    const spies = [
      spyOn(identity, "getProcessApplicationPackage").mockReturnValue("fixture"),
      spyOn(previews, "hasPreviewReader").mockReturnValue(true),
      spyOn(previews, "previewService").mockReturnValue(service),
      spyOn(previews, "setPreviewSubmit").mockImplementation((value) => {
        submit = value;
      }),
      spyOn(store, "setupPreviews").mockResolvedValue(undefined),
    ];
    const sync = await startProcessSync({ application: "preview-stop-fixture" });
    const stopped = Promise.withResolvers<void>();
    let stop = async () => {};
    const unwatch = atDelivery(
      getProcessNats(),
      (message) => message.string().includes(source.key),
      () => stopped.resolve(stop()),
    );
    try {
      stop = await startPreviewsRuntime();
      await submit(source, "high");
      await stopped.promise;
      unwatch();
      stop = await startPreviewsRuntime();
      expect(await made.promise).toEqual(source);
    } finally {
      unwatch();
      await stop();
      await sync.stop();
      for (const spy of spies) spy.mockRestore();
    }
  },
  30_000,
);
