import type { ThemeMode } from "@k2b/fibel";
import { type FibelSsrTemplateOptions, fibelSsrTemplate } from "@k2b/fibel/solid";
import { createConfig } from "@k2b/ssr";
import { keyboardPlatformScript } from "@k2b/ui";
import { foldScript, popupPropertiesScript } from "@k2b/ui/v2";
import { renderFontPreloads } from "./font-assets";
import { siteUrl } from "./site-config";
import { renderSolidImportMap } from "./solid-import-map";

const solidExternals = ["solid-js", "solid-js/jsx-runtime", "solid-js/store", "solid-js/web"];

export type PageOptions = {
  title: string;
  description: string;
  path: string;
  theme: ThemeMode;
  styles?: string[];
  /** The page's language (`<html lang>`); English when not set. */
  lang?: string;
};

const dev = process.env.NODE_ENV !== "production";

/**
 * An example inside a page reloads together with that page. A browser opens six connections to one host at most, so a
 * page full of examples would never finish loading if each one kept its own connection for reloads.
 */
const framedReloadScript = dev ? "<script>if (parent !== self) window.__ssr_reload = true;</script>" : "";

const escapeAttribute = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export const { config, html, plugin } = createConfig<PageOptions>({
  dev,
  rootDir: import.meta.dir,
  external: solidExternals,
  template: ({ body, scripts, title, description, path, theme, styles = [], lang = "en" }) => {
    const canonical = siteUrl ? `${siteUrl}${path}` : path;
    const stylesheets = ["/assets/homepage.css", ...styles]
      .map((href) => `<link rel="stylesheet" href="${escapeAttribute(href)}">`)
      .join("\n    ");

    return `<!doctype html>
<html lang="${escapeAttribute(lang)}" class="${theme}" data-theme="${theme}" style="color-scheme:${theme}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="view-transition" content="same-origin">
    <meta name="theme-color" content="${theme === "dark" ? "#0e0f12" : "#ffffff"}">
    <title>${escapeAttribute(title)}</title>
    <meta name="description" content="${escapeAttribute(description)}">
    <link rel="canonical" href="${escapeAttribute(canonical)}">
    <link rel="icon" type="image/svg+xml" href="/assets/logo.svg">
    ${renderFontPreloads("/assets", true)}
    ${renderSolidImportMap("/assets")}
    ${stylesheets}
    <script>${keyboardPlatformScript}</script>
    <script>${popupPropertiesScript}</script>
    <script>${foldScript}</script>
    ${framedReloadScript}
  </head>
  <body class="cloud-site cloud-standalone">
    ${body}
    ${scripts}
  </body>
</html>`;
  },
});

export const { html: fibelHtml } = createConfig<FibelSsrTemplateOptions>({
  dev,
  rootDir: import.meta.dir,
  template: fibelSsrTemplate,
});
