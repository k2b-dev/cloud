import { resolve } from "node:path";
import { registerSsrTestPlugin } from "../../../../../../../../packages/ui/test/ssr-test-plugin";

// The server and the browser build must derive the same island ids, including when bunfig preloads this plugin.
registerSsrTestPlugin({ dev: true, rootDir: resolve(import.meta.dir, "../../../.."), componentRoots: [] });
