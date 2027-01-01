import tailwind from "bun-plugin-tailwind";
import { cp, mkdir, readdir, rm } from "fs/promises";
import { dirname, join, resolve } from "path";
import { dropVendorAnyCopiesIn } from "../../../../packages/cloud/scripts/css-vendor-any";
import { exportApis } from "./api/export";
import { writeExampleRegistry } from "./ui/demo-sections/charts/examples/generate";
import { writeShowcaseIndex } from "./ui/showcase/components/generate";

const siteRoot = resolve(import.meta.dir, "..");
const generated = join(siteRoot, "assets", "generated");
const fibelPublic = join(siteRoot, ".fibel", "public");
const solidRoot = dirname(Bun.resolveSync("solid-js/package.json", siteRoot));

export async function buildUiAssets(outdir: string) {
  const { transformAsync } = await import("@babel/core");
  const typescript = (await import("@babel/preset-typescript")).default;
  const solid = (await import("babel-preset-solid")).default;
  // Both standalone PWA previews open the same UI components. Keep the Lightbox frame lazy.
  const examples = await Bun.build({
    entrypoints: [join(siteRoot, "src", "ui", "touch", "touch.tsx")],
    outdir: join(outdir, "pwa"),
    naming: { entry: "[name].[ext]", chunk: "[name]-[hash].[ext]" },
    plugins: [
      {
        name: "pwa-examples",
        setup(build) {
          build.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom" }]],
            });
            if (!result?.code) throw new Error(`Could not compile ${path}`);
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
    target: "browser",
    splitting: true,
    minify: process.env.NODE_ENV === "production",
  });
  if (!examples.success) throw new AggregateError(examples.logs, "Could not build the PWA previews.");
  const iconSheet = Bun.resolveSync("@k2b/ui/icons/tabler.css", siteRoot);
  const result = await Bun.build({
    entrypoints: [join(siteRoot, "src", "ui", "cloud-ui.css"), join(siteRoot, "src", "ui", "cloud-components.css"), iconSheet],
    outdir,
    naming: "[name].[ext]",
    // Bun writes small files into the stylesheet, which would make every page load the whole icon font with its styles.
    external: ["./tabler-icons-*.woff2"],
    plugins: [tailwind],
    minify: process.env.NODE_ENV === "production",
  });
  if (!result.success) {
    throw new AggregateError(result.logs, "Could not build the UI showcase stylesheets.");
  }
  for (const file of await readdir(dirname(iconSheet)))
    if (/^tabler-icons-.*\.woff2$/.test(file)) await cp(join(dirname(iconSheet), file), join(outdir, file));
  // Apply the same selector cleanup as the applications whose screens run in the examples.
  await dropVendorAnyCopiesIn(outdir);
}

export async function buildAssets() {
  // A new example file appears without a hand-kept list that parallel changes would share.
  writeExampleRegistry();
  writeShowcaseIndex();
  await rm(generated, { recursive: true, force: true });
  await mkdir(generated, { recursive: true });
  await exportApis();
  await buildUiAssets(generated);

  await mkdir(fibelPublic, { recursive: true });
  const fibelStyles = await Bun.build({
    entrypoints: [join(siteRoot, "src", "fibel.css")],
    outdir: fibelPublic,
    naming: "styles.[ext]",
    plugins: [tailwind],
    minify: process.env.NODE_ENV === "production",
  });
  if (!fibelStyles.success) {
    throw new AggregateError(fibelStyles.logs, "Could not build the Fibel stylesheet.");
  }
  const compiledFibelStyles = await Bun.file(join(fibelPublic, "styles.css")).text();
  if (/@(?:apply|source|tailwind)\b/.test(compiledFibelStyles)) {
    throw new Error("Fibel stylesheet still contains uncompiled Tailwind directives.");
  }

  const solidMode = process.env.NODE_ENV === "production" ? "solid.js" : "dev.js";
  const solidWebMode = process.env.NODE_ENV === "production" ? "web.js" : "dev.js";
  const solidStoreMode = process.env.NODE_ENV === "production" ? "store.js" : "dev.js";
  await cp(join(solidRoot, "dist", solidMode), join(generated, "solid.js"), { force: true });
  await cp(join(solidRoot, "web", "dist", solidWebMode), join(generated, "solid-web.js"), { force: true });
  await cp(join(solidRoot, "store", "dist", solidStoreMode), join(generated, "solid-store.js"), { force: true });
}

if (import.meta.main) await buildAssets();
