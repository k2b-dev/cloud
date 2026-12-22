import { LocaleProvider } from "@k2b/ui";
import { Button, Icon, pageAccent } from "@k2b/ui/v2";
import type { JSX } from "solid-js/jsx-runtime";
import { servedStylesheets } from "../_internal/page-stylesheets";
import { registeredCoreRoutes } from "../_internal/runtime-watcher";
import { getLocale } from "../server/locale";
import { getTimeZone } from "../server/time";
import { resolveAppPresentations } from "../shared/app-presentation";
import { readThemePreferenceFromCookieHeader } from "../shared/theme";
import { resolveCurrentApp } from "./app-appearance";
import type { MinimalLayoutContext } from "./layout-context";
import MinimalLayoutPreferences from "./MinimalLayoutPreferences.island";
import MinimalLayoutPreferencesV2 from "./MinimalLayoutPreferencesV2.island";
import { profilePreferencesMessages } from "./profile-preferences-messages";
import TimezoneCookie from "./TimezoneCookie.island";

/**
 * @deprecated The language and theme settings always sit in the footer; a
 * position is treated like `true`.
 */
export type MinimalLayoutPreferencePosition = "top-left" | "top-right" | "bottom-left" | "bottom-right";

export type MinimalLayoutProps = {
  children: JSX.Element;
  c: MinimalLayoutContext;
  /**
   * Render the footer with legal links and the language and theme settings
   * (default), or `false` for embeds and fixed presentation surfaces.
   */
  preferences?: boolean | MinimalLayoutPreferencePosition;
  /** Set to false on a form with no local dates. The browser still records its time zone for subsequent pages. */
  reloadOnTimezoneChange?: boolean;
  /**
   * The page's content is built with `@k2b/ui/v2` (provisional), as `Layout ui="v2"`: it stands in a v2 scope in the
   * app's colour, filling the window above the footer (a visitor page, a form, a kiosk screen). No Cloud chrome; the
   * footer with the legal links and the language and theme settings stays as it is.
   */
  ui?: "v2";
  /**
   * With `ui="v2"`: from 1024 px the content stands as a centred card on the page's canvas, at most 1200 px wide for a
   * page (`"page"`, a venue's programme) or 560 px for one task (`"task"`, a feedback form), as tall as its content. On
   * the phone it keeps the full width and the text edge. Without it the content spans the window.
   */
  measure?: "page" | "task";
  /**
   * With `ui="v2"`: the Empfang (reception) frame of every page before or outside the Cloud: who runs this door on
   * top (the plate), one calm column on a fixed wash of the house colour, and the quiet footer. It takes the place
   * of `measure`. See `MinimalLayoutReception`.
   */
  reception?: MinimalLayoutReception;
  /**
   * With `ui="v2"`: the page also holds islands built on `@k2b/ui` v1, such as a hosted Code page's label, its notices
   * and its questions. It links Core's global.css in place of v2.css; global.css carries the same v2 rules, so the
   * frame and the footer look the same.
   */
  v1Islands?: boolean;
};

/**
 * The Empfang frame. `width` is the column: `form` 360 px (sign-in, a password), `share` 480 px (a consent, a share),
 * `document` 640 px (a file, a document, a Code page), `wide` 960 px (a place's guest page); `form` when not set.
 * Without `plate` the plate is the operator's: the installation's logo and name (the `app.name` setting). A page of a
 * place gives its own `plate`: its mark (sign or picture on its colour), its name, one quiet line and at most one
 * action, the page's one primary. Its colour washes the page and paints the primary; the operator then stands quietly
 * in the footer. `align: "top"` starts the column at one fixed height instead of centring it, for pages a visitor moves
 * between whose task grows or shrinks, such as the kinds of account of the sign-in: the plate never moves.
 * `align: "middle"` centres the column and its plate on every width, including the phone, for a short message such
 * as a thank-you or a dead link. The default (`"center"`) centres on wider screens and starts at the top on phones.
 * `align: "start"` starts it right under the frame's own top edge (64 px, 40 px on phones), for a tall task whose
 * height only the browser learns, such as a public Code page in its frame: the plate never moves, and the task's end
 * and the footer stay in the first window where they fit.
 */
export type MinimalLayoutReception = {
  width?: "form" | "share" | "document" | "wide";
  plate?: ReceptionPlate;
  align?: "center" | "middle" | "top" | "start";
};

export type ReceptionPlate = {
  name: string;
  /** One quiet line under the name, such as the place's town. */
  meta?: string;
  /** The sign of the place: a Tabler icon on its colour, or its picture. `color` is `#rrggbb` or `#rgb`. */
  mark: { icon?: string; image?: string; color?: string };
  /** The page's one primary action at the end of the plate, such as "Bewerten". */
  action?: { label: string; href: string; icon?: string };
};

/** A v2 page beside an older Core: the frame its sheet lacks, inline (the page fills the window above the footer). */
const OLDER_CORE = {
  page: "display:flex;flex-direction:column;min-height:100dvh",
  // the v2 content paints its own surface, in both themes: the older body has v1's
  main: "display:flex;flex:1 1 auto;min-height:0;min-width:0;background:var(--k2-surface)",
  // a place's plate in the Empfang frame, plain: its name, its line and its action above the content
  column: "display:flex;flex-direction:column;flex:1 1 auto;min-width:0",
  plate: "display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 16px;padding:16px",
  name: "margin:0;font-size:20px;font-weight:600",
};

export default function MinimalLayout(props: MinimalLayoutProps) {
  const cookie = props.c.req.raw.headers.get("Cookie") ?? "";
  const theme = readThemePreferenceFromCookieHeader(cookie);
  const locale = getLocale(props.c);
  // A v2 page's content is the v2 scope; its app colours sit on the body (see `page.appUi`), from the app that owns the
  // address, as in Layout. A page without the runtime middleware knows no apps and keeps v2's own colour.
  // It links Core's v2.css alone: v2 and Cloud's v2 additions, without v1 and the shell (see `pageStylesheetLinks`).
  // A Core from before that sheet serves no v2.css, and its global.css has neither the v2 frame of this page nor its
  // v2 footer: beside it the page keeps global.css and the v1 footer, and its frame comes inline.
  const v2 = props.ui === "v2";
  const v2Sheet = v2 && servedStylesheets("v2", registeredCoreRoutes()) === "v2";
  if (v2) {
    const page = props.c.get("page");
    const app = resolveCurrentApp(props.c.get("runtime")?.apps ?? [], new URL(props.c.req.raw.url).pathname);
    page.appAccent = app?.appearance?.accent;
    page.appPrimary = app?.appearance?.primary;
    Object.assign(page, v2Sheet && !props.v1Islands ? { appUi: "v2", stylesheets: "v2" } : { appUi: "v2" });
  }
  // Without the footer the main area is the v2 scope; with it, the whole page is (see below), or beside an older Core
  // the main area alone.
  // (A `style` is written only where it is set: Solid's server writes an empty one for `undefined`.)
  // The measure is a rule of the v2 sheet; beside an older Core, whose sheet lacks it, the content spans the window.
  const operatorName: unknown = props.c.get("settings")?.app?.name;
  const operator = typeof operatorName === "string" && operatorName.trim() ? operatorName : "Cloud";
  const plate = props.reception?.plate;
  const accent = plate?.mark.color ? pageAccent(plate.mark.color)?.vars : undefined;
  // The Empfang frame on the server's markup: the plate, then the page's task in one column; nothing moves later.
  const reception = (width: NonNullable<MinimalLayoutReception["width"]>, scope: boolean) => (
    <main
      class={scope ? "k2-ui minimal-layout-main" : "minimal-layout-main"}
      data-reception={width}
      data-align={props.reception?.align !== "center" ? props.reception?.align : undefined}
      // a place's colour, worked out on the server: the wash and the primary are final on the first paint
      {...(accent ? { "data-k2-accent": "", style: accent } : {})}
    >
      <div class="minimal-reception-col">
        <header class="minimal-reception-plate" data-action={plate?.action ? "" : undefined}>
          {plate ? (
            // the place's sign as a strong tile in its colour, the size of the house's logo: it carries who this is
            <span class="minimal-reception-mark" aria-hidden="true">
              {plate.mark.image ? <img src={plate.mark.image} alt="" /> : <Icon name={plate.mark.icon ?? "building"} />}
            </span>
          ) : (
            // a square box of its own from the first paint: the logo's load moves nothing
            <img class="minimal-reception-logo" src="/branding/logo" alt="" width="44" height="44" />
          )}
          <div class="minimal-reception-who">
            <p class="minimal-reception-house">{plate?.name ?? operator}</p>
            {plate?.meta ? <p class="minimal-reception-meta">{plate.meta}</p> : null}
          </div>
          {plate?.action ? (
            <Button variant="primary" icon={plate.action.icon} href={plate.action.href}>
              {plate.action.label}
            </Button>
          ) : null}
        </header>
        <div class="minimal-reception-task">{props.children}</div>
      </div>
    </main>
  );
  const content = (scope: boolean, kiosk: boolean) =>
    !v2 ? (
      props.children
    ) : v2Sheet && props.reception ? (
      reception(props.reception.width ?? "form", scope)
    ) : v2Sheet ? (
      <main class={scope ? "k2-ui minimal-layout-main" : "minimal-layout-main"} data-measure={props.measure}>
        {props.children}
      </main>
    ) : (
      <main class="k2-ui minimal-layout-main" style={kiosk ? `${OLDER_CORE.main};height:100dvh` : OLDER_CORE.main}>
        {plate ? (
          // beside an older Core, whose sheet lacks the frame, a place still says who it is and keeps its one action
          <div style={OLDER_CORE.column}>
            <header style={OLDER_CORE.plate}>
              <p style={OLDER_CORE.name}>{plate.name}</p>
              {plate.meta ? <p style="margin:0">{plate.meta}</p> : null}
              {plate.action ? <a href={plate.action.href}>{plate.action.label}</a> : null}
            </header>
            {props.children}
          </div>
        ) : (
          props.children
        )}
      </main>
    );

  if (props.preferences === false) {
    return (
      <LocaleProvider locale={locale}>
        <TimezoneCookie renderedTimeZone={getTimeZone(props.c)} reload={props.reloadOnTimezoneChange} />
        {content(true, true)}
      </LocaleProvider>
    );
  }

  const t = profilePreferencesMessages.resolve([locale]).t;
  // Aggregate every running app's legal links like Layout (last wins on
  // duplicate href). Unlike Layout, MinimalLayout does not require
  // middleware.runtime(); without it the footer has no legal links.
  const apps = resolveAppPresentations(props.c.get("runtime")?.apps ?? [], locale);
  const page = (inner: JSX.Element) =>
    v2Sheet ? (
      <div class="k2-ui minimal-layout" data-ui="v2">
        {inner}
      </div>
    ) : v2 ? (
      <div class="minimal-layout" style={OLDER_CORE.page}>
        {inner}
      </div>
    ) : (
      <div class="minimal-layout">{inner}</div>
    );
  const legalLinks = [...new Map(apps.flatMap((app) => (app.legalLinks ?? []).map((link) => [link.href, link] as const))).values()];

  return (
    <LocaleProvider locale={locale}>
      <TimezoneCookie renderedTimeZone={getTimeZone(props.c)} reload={props.reloadOnTimezoneChange} />
      {/* On v2 the page and its footer are one v2 scope with v2 menus, so it needs no v1 stylesheet. */}
      {page(
        <>
          {content(false, false)}
          <footer
            class="minimal-layout-footer"
            data-ui={v2Sheet ? "v2" : undefined}
            data-reception={v2Sheet && props.reception ? "" : undefined}
          >
            {/* a place's own plate stands on top; the house that runs the door is named here, quietly */}
            {v2Sheet && plate ? (
              <span class="minimal-reception-operator">
                <img src="/branding/logo" alt="" width="14" height="14" />
                {operator}
              </span>
            ) : null}
            {legalLinks.length > 0 && (
              <nav class="minimal-layout-footer__links" aria-label={t.legalLinks}>
                {legalLinks.map((link) => (
                  // A new tab keeps a started upload or a filled-in form on this page.
                  <a href={link.href} target="_blank" rel="noopener">
                    {link.label}
                  </a>
                ))}
              </nav>
            )}
            {v2Sheet ? <MinimalLayoutPreferencesV2 initialTheme={theme} /> : <MinimalLayoutPreferences initialTheme={theme} />}
          </footer>
        </>,
      )}
    </LocaleProvider>
  );
}
