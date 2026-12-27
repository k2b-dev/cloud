import { cp, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { LocaleProvider } from "@k2b/ui";
import { For, type JSX } from "solid-js";
import { html, type PageOptions } from "./config";
import { siteMessages } from "./frame/messages";
import { NotFound } from "./frame/NotFound";
import Overview from "./frame/Overview.island";
import { type Locale, locales, pageHref, siteFor } from "./site";
import { tools } from "./tools";

// The build runs this file once from its bundle. It writes every page and the browser code into the given folder.
const [outdir, stylesheet] = Bun.argv.slice(2);
if (!outdir || !stylesheet) throw new Error("render needs the output folder and the address of the stylesheet");

const write = async (path: string, content: () => JSX.Element, options: Omit<PageOptions, "stylesheet">) => {
  const page = await html(() => <LocaleProvider locale={options.locale}>{content()}</LocaleProvider>, { ...options, stylesheet });
  await mkdir(dirname(join(outdir, path)), { recursive: true });
  await Bun.write(join(outdir, path), page);
};

const alternates = (tool?: string): Record<Locale, string> => ({ de: pageHref("de", tool), en: pageHref("en", tool) });

for (const locale of locales) {
  const { t } = siteMessages.resolve([locale]);
  const withoutScript = () => (
    <noscript>
      <p>{t.noScript}</p>
    </noscript>
  );
  await write(
    `${locale}/index.html`,
    () => (
      <>
        <Overview site={siteFor(tools, locale)} />
        {withoutScript()}
      </>
    ),
    { locale, title: t.siteName, description: t.siteDescription, alternates: alternates() },
  );
  for (const tool of tools) {
    const { name, description } = tool.text[locale];
    await write(
      `${locale}/${tool.id}/index.html`,
      () => (
        <>
          {tool.page(siteFor(tools, locale, tool.id))}
          {withoutScript()}
        </>
      ),
      {
        locale,
        title: `${name} · ${t.siteName}`,
        description,
        alternates: alternates(tool.id),
        connect: tool.connect,
        wasmWorker: tool.wasmWorker,
      },
    );
  }
}

// `/` has no language of its own. The browser's first language of the two decides, and without JavaScript the person.
const preferred = `(navigator.languages.find((language)=>/^(de|en)\\b/i.test(language))||"en").slice(0,2).toLowerCase()`;
await write(
  "index.html",
  () => (
    <noscript>
      <For each={locales}>
        {(locale) => (
          <p>
            <a href={pageHref(locale)} lang={locale}>
              {siteMessages.resolve([locale]).t.siteName}
            </a>
          </p>
        )}
      </For>
    </noscript>
  ),
  {
    locale: "en",
    title: siteMessages.resolve(["en"]).t.siteName,
    alternates: alternates(),
    script: `location.replace("/"+${preferred}+"/")`,
  },
);

// The language of an unknown address is the one it starts with, else the browser's.
await write(
  "404.html",
  () => (
    <For each={locales}>
      {(locale) => (
        <div data-not-found={locale} lang={locale}>
          <LocaleProvider locale={locale}>
            <NotFound locale={locale} />
          </LocaleProvider>
        </div>
      )}
    </For>
  ),
  {
    locale: "en",
    title: "404",
    script: `document.documentElement.lang=(/^\\/(de|en)\\b/.exec(location.pathname)||[])[1]||${preferred}`,
  },
);

// The pages load the browser code from a folder named after its content, so a server may cache it for good.
const built = join(dirname(Bun.main), "_ssr");
const { version }: { version: string } = await Bun.file(join(built, "manifest.json")).json();
for (const file of new Bun.Glob("*").scanSync(built)) {
  // Everything that the code may load, such as a font, but not the list of the build itself.
  if (file === "manifest.json") continue;
  await mkdir(join(outdir, "_ssr", version), { recursive: true });
  await cp(join(built, file), join(outdir, "_ssr", version, file));
}
