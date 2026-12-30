/**
 * Dies without a chance to clean up, started as a process of its own by `contents.integration.test.ts`. With a caller and
 * a folder as its one argument, it uploads a file and dies the moment object storage has it. Without them, it runs the
 * cleanup and dies the moment a content is gone from object storage.
 */

import { bindProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { initializeTestPlatform } from "../../../../../../scripts/fixtures/test-infra";
import { contentStore, sweepContents } from "./contents";
import { incomingOf } from "./contents.test-fixture";
import { createFile } from "./files";

if (import.meta.main) {
  const { caller, folderId } = JSON.parse(process.argv[2] ?? "{}");
  await initializeTestPlatform();
  bindProcessApplicationId("core");
  const die = () => process.kill(process.pid, "SIGKILL");
  if (!caller)
    await sweepContents(
      { signal: new AbortController().signal },
      {
        file: (key) => ({
          async delete() {
            await contentStore.file(key).delete();
            die();
          },
        }),
      },
    );
  await createFile(caller, folderId, { name: "killed.txt" }, incomingOf("never seen"), {
    file(key) {
      const file = contentStore.file(key);
      return {
        write: (data, options) => file.write(data, options),
        download: (options) => file.download(options),
        delete: (options) => file.delete(options),
        async stat() {
          die();
          return file.stat();
        },
      };
    },
  });
}
