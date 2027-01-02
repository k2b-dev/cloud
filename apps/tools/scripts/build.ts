import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const repository = resolve(root, "../..");
const defaultOutdir = join(root, "dist");

/** The files of Cloud among the inputs of a bundle. The site is a website of its own and must not need any of them. */
export const cloudInputs = (inputs: readonly string[]) =>
  inputs.filter((input) => /(?:^|\/)(?:packages\/cloud|apps\/cloud|@k2b\/cloud)(?:\/|$)/.test(input));

const bundle = async (options: Bun.BuildConfig) => {
  const result = await Bun.build({ ...options, minify: true, metafile: true, define: { "process.env.NODE_ENV": '"production"' } });
  if (!result.success) throw new AggregateError(result.logs, "The build of the tools site failed");
  const cloud = cloudInputs(Object.keys(result.metafile?.inputs ?? {}).map((input) => relative(repository, resolve(input))));
  if (cloud.length > 0) throw new Error(`The tools site must not contain Cloud, but its build reads:\n${cloud.join("\n")}`);
  return result;
};

/** `@k2b/ui` is used in its built form, which a fresh checkout does not have yet. */
export const ensureUi = async (start: <Child extends Bun.Subprocess>(spawn: () => Child) => Promise<Child> = async (spawn) => spawn()) => {
  if (existsSync(join(repository, "packages/ui/dist/v2.css"))) return;
  console.log("Building @k2b/ui first, because this checkout has no build of it yet");
  const build = await start(() =>
    Bun.spawn([process.execPath, "run", "build"], {
      cwd: join(repository, "packages/ui"),
      stdio: ["ignore", "ignore", "inherit"],
    }),
  );
  if ((await build.exited) !== 0) throw new Error("The build of @k2b/ui failed");
};

/**
 * The license texts of the PDF libraries, which their licenses ask to be passed on with the code. The build of
 * `@cantoo/pdf-lib` and pdf.js takes their code into the site, so their files are read from the installed packages.
 */
const pdfLicenses = async () => {
  const installed = (name: string, from: string) => dirname(Bun.resolveSync(`${name}/package.json`, from));
  const library = installed("@cantoo/pdf-lib", root);
  const parser = installed("node-html-better-parser", library);
  const pdfjs = installed("pdfjs-dist", root);
  const files = [
    ["@cantoo/pdf-lib", join(library, "LICENSE.md")],
    ["culori", join(installed("culori", library), "LICENSE")],
    ["fflate", join(installed("fflate", library), "LICENSE")],
    ["node-html-better-parser", join(parser, "LICENSE")],
    ["html-entities", join(installed("html-entities", parser), "LICENSE")],
    ["tslib", join(installed("tslib", library), "LICENSE.txt")],
    ["pdfjs-dist", join(pdfjs, "LICENSE")],
    ["JBIG2 decoder (PDFium)", join(pdfjs, "wasm/LICENSE_JBIG2")],
    ["JBIG2 decoder, pdf.js wrapper", join(pdfjs, "wasm/LICENSE_PDFJS_JBIG2")],
    ["OpenJPEG", join(pdfjs, "wasm/LICENSE_OPENJPEG")],
    ["OpenJPEG, pdf.js wrapper", join(pdfjs, "wasm/LICENSE_PDFJS_OPENJPEG")],
  ] as const;
  return Promise.all(files.map(async ([name, path]) => `---- ${name} ----\n\n${await Bun.file(path).text()}`));
};

/** Writes the whole site into `outdir`, which must be empty. */
const buildSite = async (outdir: string) => {
  await ensureUi();
  // Loaded here, because it needs the build of @k2b/ui.
  const { plugin } = await import("../src/config");
  const temporary = await mkdtemp(join(tmpdir(), "tools-site-"));
  try {
    const styles = await bundle({
      entrypoints: [join(root, "src/styles.css")],
      outdir: join(outdir, "assets"),
      naming: "[name]-[hash].[ext]",
      // Bun writes small files into the stylesheet, which would make every page load the whole icon font with its styles.
      external: ["./tabler-icons-*.woff2"],
    });
    const icons = dirname(Bun.resolveSync("@k2b/ui/icons/tabler.css", root));
    for (const file of await readdir(icons))
      if (/^tabler-icons-.*\.woff2$/.test(file)) await cp(join(icons, file), join(outdir, "assets", file));
    const stylesheet = styles.outputs.find((output) => output.path.endsWith(".css"));
    if (!stylesheet) throw new Error("The build wrote no stylesheet");
    await bundle({ entrypoints: [join(root, "src/render.tsx")], outdir: temporary, target: "bun", plugins: [plugin()] });
    const render = Bun.spawn([process.execPath, join(temporary, "render.js"), outdir, `/assets/${basename(stylesheet.path)}`], {
      cwd: temporary,
      env: { ...process.env, NODE_ENV: "production" },
      stdio: ["ignore", "inherit", "inherit"],
    });
    if ((await render.exited) !== 0) throw new Error("The pages could not be written");
    const licenses = await Promise.all(["LICENSE", "THIRD_PARTY_NOTICES.md"].map((file) => Bun.file(join(repository, file)).text()));
    await Bun.write(join(outdir, "licenses.txt"), [...licenses, ...(await pdfLicenses())].join("\n\n"));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
};

if (import.meta.main) {
  const help = `Usage: bun apps/tools/scripts/build.ts [--outdir PATH]

Builds the tools site as a folder of static files. Without --outdir it replaces apps/tools/dist.
Another folder must be empty or not exist yet.`;
  if (Bun.argv.includes("--help")) {
    console.log(help);
    process.exit(0);
  }
  const flag = Bun.argv.indexOf("--outdir");
  const given = flag > 0 ? Bun.argv[flag + 1] : undefined;
  if (flag > 0 && !given) throw new Error("--outdir needs a folder");
  const outdir = given ? resolve(given) : defaultOutdir;
  if (outdir === defaultOutdir) await rm(defaultOutdir, { recursive: true, force: true });
  await mkdir(outdir, { recursive: true });
  if ((await readdir(outdir)).length > 0) throw new Error(`${outdir} is not empty`);
  await buildSite(outdir);
  console.log(`Built the tools site in ${outdir}`);
}
