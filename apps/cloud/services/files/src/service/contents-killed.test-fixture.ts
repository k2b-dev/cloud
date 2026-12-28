/**
 * Uploads a file and dies the moment object storage has it, without a chance to clean up. Started as a process of its own
 * by `contents.integration.test.ts`, with the caller and the folder as its one argument.
 */

import { bindProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { initializeTestPlatform } from "../../../../../../scripts/fixtures/test-infra";
import { contentStore } from "./contents";
import { incomingOf } from "./contents.test-fixture";
import { createFile } from "./files";

if (import.meta.main) {
  const { caller, folderId } = JSON.parse(process.argv[2] ?? "{}");
  await initializeTestPlatform();
  bindProcessApplicationId("core");
  await createFile(caller, folderId, { name: "killed.txt" }, incomingOf("never seen"), {
    file(key) {
      const file = contentStore.file(key);
      return {
        write: (data, options) => file.write(data, options),
        stream: (options) => file.stream(options),
        delete: () => file.delete(),
        async stat() {
          process.kill(process.pid, "SIGKILL");
          return file.stat();
        },
      };
    },
  });
}
