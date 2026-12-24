import { resolve } from "node:path";
import { registerSsrTestPlugin } from "../../../../../../../../../packages/ui/test/ssr-test-plugin";

// The runner preloads this compiler before the browser fixtures. Use the same
// root as buildIslands so their server IDs always name the emitted client files.
registerSsrTestPlugin({ dev: true, rootDir: resolve(import.meta.dir, "../../../../.."), componentRoots: [] });
