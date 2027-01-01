import { expect, test } from "bun:test";
import { registerSsrTestPlugin } from "../../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });

const { checkEmojiMessages } = await import("./emoji-messages");

test("keeps every shipped locale of the emoji picker complete", () => {
  expect(checkEmojiMessages()).toEqual([]);
});
