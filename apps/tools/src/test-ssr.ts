import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerSsrTestPlugin } from "../../../packages/ui/test/ssr-test-plugin";

// A test imports this file first, then a tool or the list of tools with `await import()`. The plugin looks for islands
// in its root, so the root is an empty folder of its own.
const root = mkdtempSync(join(tmpdir(), "tools-site-ssr-"));
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
registerSsrTestPlugin({ dev: true, rootDir: root });
