import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { bundleMaintenanceScript, scriptAsset } from "../src/maintenance-scripts-bundle";

// The scripts of the maintenance page: the server reads them next to its bundle and never builds anything itself.
const assets = resolve(z.string().min(1).parse(process.env.DIST_DIR), "assets");
await mkdir(assets, { recursive: true });
for (const name of ["offer", "game"] as const) await Bun.write(resolve(assets, scriptAsset(name)), await bundleMaintenanceScript(name));
