import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import { cssDeclarations, readShippedCssRules, splitTopLevel } from "../styles/css-contract-test-helpers";

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-surfaces-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Avatar } = await import("./Avatar");
const { DescriptionList } = await import("./DescriptionList");
const { ChangeList } = await import("./ChangeList");
const { DotStrip } = await import("./DotStrip");
const { LinkCard } = await import("./LinkCard");
const { NotFoundState } = await import("./NotFoundState");
const { NoticeCard } = await import("./NoticeCard");
const { NoticeRow } = await import("./NoticeRow");
const { Paper } = await import("./Paper");
const { LocaleProvider } = await import("../intl/locale");
const { default: Placeholder } = await import("./Placeholder");
const { Illustration } = await import("../internal/illustration");
const { ProgressBar } = await import("./ProgressBar");
const { ProgressRing } = await import("./ProgressRing");
const { StatCell } = await import("./StatCell");
const { StatGrid } = await import("./StatGrid");
const { StatusBadge } = await import("./StatusBadge");
const { Skeleton } = await import("./Skeleton");
const { Tag } = await import("./Tag");

const stylesDir = resolve(import.meta.dir, "../styles");
const stylesheets = readdirSync(stylesDir).filter((file) => file.endsWith(".css"));
const baseCss = readFileSync(resolve(stylesDir, "index.css"), "utf8");
const parityCss = readFileSync(resolve(stylesDir, "surfaces-widgets-parity.css"), "utf8");
const ownedSelectors =
  /\.k2b-(paper|avatar|link-card|not-found|notice-card|notice-grid|placeholder|progress|stat-grid|stat-cell|status-badge|widget)/;
const ownedSelectorFiles = new Set(stylesheets.filter((file) => ownedSelectors.test(readFileSync(resolve(stylesDir, file), "utf8"))));

describe("@k2b/ui Cloud-faithful surfaces", () => {
  test("NoticeCard icon true shows the tone's dialog icon and names the tone for screen readers", () => {
    const warning = renderToString(() =>
      createComponent(NoticeCard, { tone: "warning", icon: true, children: "Anyone with the link sees this." }),
    );
    expect(warning).toContain("data-icon");
    expect(warning).toContain("ti ti-alert-triangle k2b-notice-card__icon");
    expect(warning).toContain('<span class="k2b-sr-only">Warning: </span>');
    const danger = renderToString(() => createComponent(NoticeCard, { tone: "danger", icon: true, children: "Gone" }));
    expect(danger).toContain("ti ti-alert-octagon");
    const info = renderToString(() => createComponent(NoticeCard, { tone: "info", icon: true, children: "Note" }));
    expect(info).toContain("ti ti-info-circle");
    expect(info).not.toContain("k2b-sr-only");
  });

  test("NoticeCard layout card keeps the card for its icon and closes with the actions", () => {
    const html = renderToString(() =>
      createComponent(NoticeCard, {
        tone: "warning",
        icon: true,
        layout: "card",
        title: "Review needed",
        meta: "Due Friday",
        detail: "2 rows have no owner.",
        actions: "Assign owners",
      }),
    );
    expect(html).toMatch(/^<article class="k2b-notice-card\s*" data-tone="warning" data-card-icon="" data-actions="">/);
    expect(html).not.toContain("data-icon");
    expect(html).toContain('<span class="k2b-sr-only">Warning: </span>');
    expect(html).toContain(
      '<p class="k2b-notice-card__description">2 rows have no owner.</p><div class="k2b-notice-card__actions">Assign owners</div></div></article>',
    );
    // The compact status line is still what an icon alone gives, and a notice without actions keeps its markup.
    const line = renderToString(() => createComponent(NoticeCard, { tone: "warning", icon: true, title: "x" }));
    expect(line).toMatch(/data-icon=""/);
    expect(line).not.toMatch(/data-card-icon|data-actions|k2b-notice-card__actions/);
    // A notice without actions keeps its exact bytes; an absent attribute must not leave a stray space before `>`.
    expect(renderToString(() => createComponent(NoticeCard, { title: "x" }))).toMatch(
      /^<article class="k2b-notice-card\s*" data-tone="neutral"><div class="k2b-notice-card__content">/,
    );
    // Actions that render nothing, such as `readOnly() || <Button />` while read-only, add no row.
    expect(renderToString(() => createComponent(NoticeCard, { title: "x", actions: true }))).toBe(
      renderToString(() => createComponent(NoticeCard, { title: "x" })),
    );
    // Without an icon the layout changes nothing.
    expect(renderToString(() => createComponent(NoticeCard, { layout: "card", title: "x" }))).toBe(
      renderToString(() => createComponent(NoticeCard, { title: "x" })),
    );
  });

  test("NoticeRow server-renders its two summary lines, AI tone and reserved actions", () => {
    const html = renderToString(() =>
      createComponent(NoticeRow, {
        tone: "ai",
        icon: "ti ti-shield-check",
        children: "Ready to enable.",
        detail: "Mailbox · reads mail",
        detailTitle: "Mailbox · reads mail",
        actions: ["See everything", "Enable"],
      }),
    );
    expect(html).toContain('data-row=""');
    expect(html).toContain('data-tone="ai"');
    expect(html).toContain('data-reserve=""');
    expect(html.match(/<div class="k2b-notice-card__actions">([\s\S]*?)<\/div>/)?.[1]?.replace(/<!--.*?-->/g, "")).toBe(
      "See everythingEnable",
    );
    expect(html).toContain('<p class="k2b-notice-card__title">Ready to enable.</p>');
    expect(html).toContain('class="k2b-notice-card__detail-text" title="Mailbox · reads mail">Mailbox · reads mail</span>');
    expect(html).not.toContain("k2b-notice-card__body");
    const terminal = renderToString(() => createComponent(NoticeRow, { children: "Done.", reserve: false }));
    expect(terminal).not.toContain("data-reserve");
    expect(terminal).not.toContain("k2b-notice-card__actions");
  });

  test("a final NoticeRow with controls has no empty phone spacer, while transitions retain their reserve", () => {
    const html = renderToString(() =>
      createComponent(NoticeRow, { children: "Saved.", detail: "Version 2", reserve: false, actions: "Open" }),
    );
    expect(html).toContain('data-actions=""');
    expect(html).not.toContain("data-reserve");
    const rules = readShippedCssRules(stylesDir).filter((rule) => rule.context === "@container (max-width: 35rem)");
    const declaration = (selector: string, property: string) =>
      rules.filter((rule) => rule.selector === selector).flatMap((rule) => cssDeclarations(rule.body).get(property) ?? []);
    const row = ".k2b-ui .k2b-notice-card[data-row][data-detail]";
    expect(declaration(`${row}[data-actions]:not([data-reserve])`, "grid-template-rows")).toEqual(["auto auto auto"]);
    expect(declaration(`${row}:not([data-reserve]) .k2b-notice-card__actions`, "grid-row")).toEqual(["3"]);
    expect(declaration(row, "grid-template-rows")).toEqual(["auto auto minmax(.5rem, 1fr) auto"]);
    expect(declaration(`${row} .k2b-notice-card__actions`, "grid-row")).toEqual(["4"]);
  });

  test("NoticeRow icon=true resolves each tone icon and inherits its screen-reader language", () => {
    for (const locale of ["en", "de"])
      for (const [tone, icon, en, de] of [
        ["success", "ti-circle-check", "Success", "Erfolgreich"],
        ["warning", "ti-alert-triangle", "Warning", "Warnung"],
        ["danger", "ti-alert-octagon", "Caution", "Achtung"],
      ] as const) {
        const html = renderToString(() =>
          createComponent(LocaleProvider, {
            locale,
            get children() {
              return createComponent(NoticeRow, { tone, icon: true, children: "Review result", detail: "No changes" });
            },
          }),
        );
        expect(html).toContain(icon);
        expect(html).toContain(`k2b-sr-only">${locale === "de" ? de : en}: `);
        expect(html).not.toContain("ti-info-circle");
      }
  });

  test("NoticeRow renders one notice row: decorative tile, text, then the action, with NoticeCard's tones", () => {
    const html = renderToString(() =>
      createComponent(NoticeRow, {
        tone: "danger",
        tile: "ti ti-photo-shield",
        tileColor: "var(--k2b-reference-image)",
        "aria-label": "External images",
        children: "External images blocked",
        action: "Load images",
      }),
    );
    expect(html).toMatch(/^<article aria-label="External images" class="k2b-notice-card\s*" data-tone="danger" data-row="">/);
    expect(html).toContain(
      '<span class="k2b-notice-card__tile k2b-icon-tile" style="color:var(--k2b-reference-image)" aria-hidden="true"><i class="ti ti-photo-shield"></i></span><div class="k2b-notice-card__content">External images blocked</div><div class="k2b-notice-card__action">Load images</div></article>',
    );
    // Without a tile or an action the row keeps only its text, on the neutral tint.
    const plain = renderToString(() => createComponent(NoticeRow, { children: "Release note" }));
    expect(plain).toContain('data-tone="neutral"');
    expect(plain).not.toContain("k2b-notice-card__tile");
    expect(plain).not.toContain("k2b-notice-card__action");
  });

  test("NoticeCard and NoticeRow build each slot once on the server", () => {
    let built: string[] = [];
    const slot = (name: string) => {
      built.push(name);
      return createComponent(Tag, { children: `slot-${name}` });
    };
    const card = (eyebrow?: { label: string }) => ({
      eyebrow,
      get title() {
        return slot("title");
      },
      get meta() {
        return slot("meta");
      },
      get detail() {
        return slot("detail");
      },
      get children() {
        return slot("children");
      },
      get actions() {
        return slot("actions");
      },
    });
    const render = (view: () => ReturnType<typeof slot>) => {
      built = [];
      const html = renderToString(view);
      return { html, built: built.sort() };
    };
    const all = ["actions", "children", "detail", "meta", "title"];
    for (const result of [
      render(() => createComponent(NoticeCard, card())),
      render(() => createComponent(NoticeCard, card({ label: "Approval" }))),
    ]) {
      expect(result.built).toEqual(all);
      for (const name of all) expect(result.html.split(`slot-${name}`)).toHaveLength(2);
    }

    const row = render(() =>
      createComponent(NoticeRow, {
        get children() {
          return slot("children");
        },
        get detail() {
          return slot("detail");
        },
        get detailAction() {
          return slot("detailAction");
        },
        get actions() {
          return slot("actions");
        },
      }),
    );
    expect(row.built).toEqual(["actions", "children", "detail", "detailAction"]);

    const line = render(() =>
      createComponent(NoticeRow, {
        get children() {
          return slot("children");
        },
        get action() {
          return slot("action");
        },
      }),
    );
    expect(line.built).toEqual(["action", "children"]);

    // A slot its form does not show is not built: a card's meta without a title, a two-line row's `action`.
    const untitled = render(() =>
      createComponent(NoticeCard, {
        title: undefined,
        get meta() {
          return slot("meta");
        },
        get children() {
          return slot("children");
        },
      }),
    );
    expect(untitled.built).toEqual(["children"]);
    const twoLines = render(() =>
      createComponent(NoticeRow, {
        detail: "Version saved",
        get children() {
          return slot("children");
        },
        get action() {
          return slot("action");
        },
      }),
    );
    expect(twoLines.built).toEqual(["children"]);
  });

  test("NoticeCard keeps its calm markup without a Markdown callout icon", () => {
    const html = renderToString(() => createComponent(NoticeCard, { tone: "warning", title: "x", children: "Body" }));
    expect(html).toContain('data-tone="warning"');
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("k2b-callout");
  });

  test("renders a quiet padding-free paper with opt-in elevation and interaction", () => {
    const section = renderToString(() =>
      createComponent(Paper<"section">, { as: "section", class: "project-summary", children: "Summary" }),
    );
    const link = renderToString(() =>
      createComponent(Paper<"a">, {
        as: "a",
        href: "/projects",
        elevated: true,
        interactive: true,
        "aria-label": "Projects",
        children: "Open",
      }),
    );
    const rule = parityCss.match(/\.k2b-ui \.k2b-paper \{[^}]*\}/)?.[0] ?? "";

    expect(section).toContain("<section");
    expect(section).toContain('class="k2b-paper project-summary');
    expect(link).toContain('href="/projects"');
    expect(link).toContain('data-elevated="true"');
    expect(link).toContain('data-interactive="true"');
    expect(link).toContain('aria-label="Projects"');
    expect(rule).toContain("border: 1px solid color-mix(in srgb, var(--k2b-border) 72%, transparent)");
    expect(rule).toContain("box-shadow: var(--k2b-island-shadow)");
    expect(rule).toContain("background: var(--k2b-island-surface)");
    expect(rule).not.toContain("padding:");
    expect(parityCss).toContain('.k2b-paper[data-elevated="true"]');
    expect(parityCss).toContain("box-shadow: var(--k2b-shadow-frame)");
    expect(parityCss).toContain('.k2b-paper[data-interactive="true"]:focus-visible');
  });

  test("renders portable tags and semantic description lists", () => {
    const tag = renderToString(() =>
      createComponent(Tag, {
        color: "#7c3aed",
        icon: "ti ti-tag",
        onRemove: () => {},
        removeLabel: "Remove UI",
        children: "UI",
      }),
    );
    const list = renderToString(() =>
      createComponent(DescriptionList, {
        columns: 2,
        layout: "rows",
        actionVisibility: "progressive",
        items: [
          { term: "Owner", description: "Platform team", action: "Open" },
          { term: "Status", description: "Ready" },
        ],
      }),
    );

    // The dotted leader is opt-in: without it the list carries no leader attribute at all.
    expect(list).not.toContain("data-leader");
    expect(
      renderToString(() =>
        createComponent(DescriptionList, { layout: "rows", leader: "dotted", items: [{ term: "Total", description: "€1,475.60" }] }),
      ),
    ).toContain('data-leader="dotted"');
    expect(tag).toContain("--k2b-choice-color:#7c3aed");
    expect(tag).toContain('aria-label="Remove UI"');
    const selectedTag = renderToString(() =>
      createComponent(Tag, {
        color: "#2563eb",
        icon: "ti ti-point",
        selected: true,
        size: "lg",
        children: "Selected",
      }),
    );
    expect(selectedTag).toContain('data-size="lg"');
    expect(selectedTag).toContain('data-selected="true"');
    expect(selectedTag).toContain("ti ti-check k2b-tag__icon");
    expect(selectedTag).not.toContain("ti ti-point");
    const unselectedTag = renderToString(() =>
      createComponent(Tag, {
        selected: false,
        size: "lg",
        children: "All",
      }),
    );
    expect(unselectedTag).toContain('ti ti-check k2b-tag__icon" data-placeholder="true"');
    expect(baseCss).toContain('.k2b-ui .k2b-tag[data-selected="true"]');
    expect(baseCss).toContain("var(--k2b-choice-color, var(--k2b-action))");
    const selectedTagRule = baseCss.match(/\.k2b-ui \.k2b-tag\[data-selected="true"\] \{([^}]*)\}/)?.[1];
    const tagIconRule = baseCss.match(/\.k2b-ui \.k2b-tag__icon \{([^}]*)\}/)?.[1];
    expect(selectedTagRule).toContain("font-weight: 600");
    expect(selectedTagRule).not.toContain("outline");
    expect(tagIconRule).toContain("width: 1em");
    expect(tagIconRule).toContain("flex: 0 0 1em");
    expect(baseCss).toContain("color: var(--k2b-text);");
    expect(list).toContain("<dl");
    expect(list).toContain("<dt>Owner</dt>");
    expect(list).toContain("<dd>Platform team</dd>");
    expect(list).toContain('data-columns="2"');
    expect(list).toContain('data-layout="rows"');
    expect(list).toContain('data-action-visibility="progressive"');
    const compact = renderToString(() =>
      createComponent(DescriptionList, {
        layout: "compact",
        size: "sm",
        items: [{ term: "Project", description: "Operations" }],
      }),
    );
    expect(compact).toContain('data-layout="compact"');
    expect(compact).toContain("<dt>Project</dt>");
    expect(compact).toContain("<dd>Operations</dd>");
  });

  test("keeps Avatar portable while LinkCard exposes the Cloud color contract", () => {
    const avatar = renderToString(() => createComponent(Avatar, { name: "Ada Lovelace", src: "/ada.webp", size: "lg" }));
    const link = renderToString(() =>
      createComponent(LinkCard, {
        href: "/details",
        title: "Runtime",
        description: "Open runtime details",
        icon: "ti ti-server",
        color: "cyan",
      }),
    );

    const initials = renderToString(() => createComponent(Avatar, { name: "Ada Lovelace" }));
    const icon = renderToString(() => createComponent(Avatar, { name: "Workflow", icon: "ti ti-route" }));
    const nameless = renderToString(() => createComponent(Avatar, { name: "   " }));

    expect(avatar).toContain('src="/ada.webp"');
    expect(avatar).toContain('data-size="lg"');
    expect(initials).toContain(">AL<");
    expect(initials).toContain('aria-label="Ada Lovelace avatar"');
    expect(icon).toContain('class="ti ti-route"');
    expect(icon).toContain('aria-label="Workflow avatar"');
    expect(icon).not.toContain(">WO<");
    // An empty name renders Cloud's "?" placeholder, not initials of the
    // accessible-name fallback.
    expect(nameless).toContain(">?<");
    expect(nameless).toContain('aria-label="Unknown user avatar"');
    expect(link).toContain('href="/details"');
    expect(link).toContain('class="k2b-paper k2b-link-card');
    expect(link).toContain('data-interactive="true"');
    expect(link).toContain('data-color="cyan"');
    expect(link).toContain("Open runtime details");
    expect(link).not.toContain("k2b-link-card__meta");
  });

  test("renders Avatar rings on images and initials while preserving caller styles", () => {
    for (const src of [undefined, "/ada.webp"]) {
      const render = (props: Partial<Parameters<typeof Avatar>[0]> = {}) =>
        renderToString(() => createComponent(Avatar, { name: "Ada Lovelace", src, ...props }));
      const success = render({ ring: "success" });
      expect(success).toContain(src ? "<img " : "<span ");
      expect(success).toContain('data-ring="success"');
      expect(render()).not.toContain("data-ring");

      for (const style of [undefined, "opacity:0.5", { opacity: 0.5 }]) {
        const color = render({ ring: { color: "#123456" }, style });
        expect(color).toContain(src ? "<img " : "<span ");
        expect(color).toContain('data-ring="color"');
        expect(color).toContain("--k2b-avatar-ring:#123456");
        if (style !== undefined) expect(color).toContain("opacity:0.5");
      }
    }
  });

  test("enhanced LinkCard navigation preserves the document anchor markup", () => {
    const props = {
      href: "/storage",
      title: "Personal",
      description: "Only you",
      icon: "ti ti-home",
      color: "cyan" as const,
      meta: "Missing",
    };
    const document = renderToString(() => createComponent(LinkCard, props));
    const enhanced = renderToString(() => createComponent(LinkCard, { ...props, navigation: "enhanced", onNavigate: () => {} }));
    const attributes = (html: string) =>
      (html.match(/^<a([^>]*)>/)?.[1]?.match(/[\w-]+="[^"]*"/g) ?? []).filter((attribute) => !attribute.startsWith("data-hk=")).sort();
    expect(attributes(enhanced)).toEqual(attributes(document));
    expect(enhanced.slice(enhanced.indexOf(">"))).toBe(document.slice(document.indexOf(">")));
    expect(enhanced).toMatch(/class="k2b-paper k2b-link-card\s*"/);
    expect(enhanced).toContain('data-interactive="true"');
    expect(enhanced).toContain('data-color="cyan"');
    expect(renderToString(() => createComponent(LinkCard, { ...props, navigation: "enhanced" }))).toBe(document);
  });

  test("a plain LinkCard is a flat anchor without frame or chevron, the same with enhanced navigation", () => {
    const props = {
      href: "/storage",
      title: "Team Marketing",
      description: "Group · Cloud",
      icon: "ti ti-users",
      surface: "plain" as const,
      meta: "Missing",
    };
    const document = renderToString(() => createComponent(LinkCard, props));
    const enhanced = renderToString(() => createComponent(LinkCard, { ...props, navigation: "enhanced", onNavigate: () => {} }));
    // `Link` may leave trailing whitespace in its class; the class list is what must match.
    const attributes = (html: string) =>
      (html.match(/^<a([^>]*)>/)?.[1]?.match(/[\w-]+="[^"]*"/g) ?? [])
        .filter((attribute) => !attribute.startsWith("data-hk="))
        .map((attribute) => attribute.replace(/\s+"$/, '"'))
        .sort();
    expect(attributes(enhanced)).toEqual(attributes(document));
    expect(enhanced.slice(enhanced.indexOf(">"))).toBe(document.slice(document.indexOf(">")));
    expect(document).toMatch(/^<a[^>]*class="k2b-link-card"/);
    expect(document).toContain('data-surface="plain"');
    expect(document).not.toContain("k2b-paper");
    expect(document).not.toContain("k2b-link-card__chevron");
    expect(document).toContain('<span class="k2b-link-card__meta">Missing</span>');
    // The framed card keeps its look and chevron.
    const framed = renderToString(() => createComponent(LinkCard, { ...props, surface: undefined }));
    expect(framed).toContain("k2b-paper");
    expect(framed).toContain("k2b-link-card__chevron");
    expect(framed).not.toContain("data-surface");
  });

  test("media replaces the icon tile of a LinkCard", () => {
    const html = renderToString(() =>
      createComponent(LinkCard, {
        href: "/file",
        title: "Budget.xlsx",
        description: "Projects / Planning",
        surface: "plain",
        media: createComponent(Tag, { children: "XLSX" }),
      }),
    );
    expect(html).toContain('<div class="k2b-link-card__media">');
    expect(html).not.toContain("k2b-link-card__icon");
  });

  test("lets a LinkCard follow the app accent and carry one trailing fact", () => {
    const link = renderToString(() =>
      createComponent(LinkCard, {
        href: "/apps/pulse",
        title: "Pulse",
        description: "Metrics and dashboards",
        icon: "ti ti-activity",
        meta: "12 capabilities",
      }),
    );

    expect(link).not.toContain("data-color");
    expect(link).toMatch(/<span class="k2b-link-card__meta">12 capabilities<\/span>/);
    expect(link.indexOf("k2b-link-card__meta")).toBeLessThan(link.indexOf("k2b-link-card__chevron"));
  });

  test("renders the whole-page not-found state without imposing a main landmark", () => {
    const html = renderToString(() =>
      createComponent(NotFoundState, {
        code: "404",
        title: "Page not found",
        description: "This route does not exist.",
        action: { label: "Home", href: "/", icon: "ti ti-arrow-left" },
      }),
    );

    expect(html).toStartWith('<div class="k2b-not-found">');
    expect(html).not.toContain("<main");
    expect(html).toContain("<h1>Page not found</h1>");
    expect(html).toContain('href="/"');
  });

  test("renders persistent notices and an empty-safe responsive compound grid", () => {
    const info = renderToString(() => createComponent(NoticeCard, { title: "Scheduled maintenance", tone: "info" }));
    const neutral = renderToString(() => createComponent(NoticeCard, { title: "Release note" }));
    const deadline = renderToString(() =>
      createComponent(NoticeCard, {
        title: "Submit your request",
        meta: "Due 22 Nov",
        detail: "Late requests are planned automatically.",
        tone: "warning",
      }),
    );
    const success = renderToString(() => createComponent(NoticeCard, { children: "Import complete", tone: "success", role: "status" }));
    const notice = renderToString(() =>
      createComponent(NoticeCard, {
        title: "Database unavailable",
        detail: "Retrying in the background.",
        tone: "danger",
      }),
    );
    const empty = renderToString(() =>
      createComponent(NoticeCard.Grid, {
        items: [],
        children: () => createComponent(NoticeCard, { title: "unused" }),
      }),
    );
    const grid = renderToString(() =>
      createComponent(NoticeCard.Grid, {
        items: ["A", "B"],
        children: (title: string) => createComponent(NoticeCard, { title }),
      }),
    );

    expect(info).toContain('data-tone="info"');
    expect(neutral).toContain('data-tone="neutral"');
    expect(success).toContain('data-tone="success"');
    expect(success).toContain('role="status"');
    expect(success).toContain("k2b-notice-card__body");
    expect(notice).toContain('data-tone="danger"');
    expect(notice).toContain("Retrying in the background.");
    // No tone draws an icon; the words and the tint carry the meaning.
    for (const html of [info, neutral, success, notice, deadline]) expect(html).not.toContain("<i");
    expect(deadline).toContain(
      '<div class="k2b-notice-card__head"><p class="k2b-notice-card__title">Submit your request</p><span class="k2b-notice-card__meta">Due 22 Nov</span></div>',
    );
    expect(info).not.toContain("k2b-notice-card__meta");
    expect(empty).toBe("");
    expect(grid).toContain('data-columns="two"');
    expect(grid.match(/k2b-notice-card/g)?.length).toBeGreaterThanOrEqual(2);
  });

  test("an icon notice adds one decorative tone icon and keeps the plain notice unchanged", () => {
    const status = renderToString(() =>
      createComponent(NoticeCard, { tone: "warning", icon: "ti ti-alert-triangle", children: "No one manages access." }),
    );
    const plain = renderToString(() => createComponent(NoticeCard, { tone: "warning", children: "No one manages access." }));

    expect(status).toContain("data-icon");
    expect(status).toContain('<i class="ti ti-alert-triangle k2b-notice-card__icon" aria-hidden="true"></i>');
    expect(plain).not.toContain("data-icon");
    expect(plain).not.toContain("<i");
  });

  test("preserves placeholder state semantics", () => {
    const loading = renderToString(() =>
      createComponent(Placeholder, { title: "Loading", state: "loading", surface: "paper", variant: "panel" }),
    );
    const error = renderToString(() => createComponent(Placeholder, { description: "Try again.", state: "error", align: "left" }));

    expect(loading).toContain('role="status"');
    expect(loading).toContain('aria-live="polite"');
    expect(loading).toContain('aria-busy="true"');
    expect(loading).toContain('data-surface="paper"');
    expect(loading).toContain('class="k2b-paper k2b-placeholder');
    expect(error).not.toContain("k2b-paper");
    expect(error).toContain('role="alert"');
    expect(error).toContain("Try again.");
  });

  test("a free section shows the same drawing as a pane and keeps its translated way out in the sentence", () => {
    let reads = 0;
    const html = renderToString(() =>
      createComponent(Placeholder, {
        state: "no-results",
        get illustration() {
          reads++;
          return createComponent(Illustration, { name: "search" });
        },
        description: "For “{action}”, {action} instead.",
        inlineAction: { label: "clear the search", href: "/messages", replace: true },
      }),
    );
    expect(reads).toBe(1);
    expect(html).toContain('data-name="search"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("k2b-placeholder__icon");
    expect(html).not.toContain("k2b-paper");
    expect(html).toContain('href="/messages"');
    expect(html).toContain("data-nav-replace");
    expect(html.replace(/<[^>]*>/g, "")).toBe("For “{action}”, clear the search instead.");
  });

  test("every state but loading shows a motif in its place, or is a line of text; no icon is drawn", () => {
    const motif = (props: Parameters<typeof Placeholder>[0]) => {
      const html = renderToString(() => createComponent(Placeholder, props));
      expect(html).not.toMatch(/k2b-icon-tile|class="ti /);
      return html.match(/data-name="([a-z]+)"/)?.[1];
    };
    expect(motif({ title: "No records" })).toBe("welcome");
    expect(motif({ title: "No files", icon: "ti ti-folder-open" })).toBe("folder");
    expect(motif({ title: "No match", state: "no-results" })).toBe("search");
    expect(motif({ title: "No access", state: "no-access", variant: "panel" })).toBe("lock");
    expect(motif({ title: "Failed", state: "error", icon: "ti ti-cloud-off" })).toBe("error");
    expect(motif({ description: "No favorites", icon: "ti ti-star", variant: "inline" })).toBeUndefined();
    expect(motif({ description: "Failed", state: "error", align: "left" })).toBeUndefined();
    const loading = renderToString(() => createComponent(Placeholder, { title: "Loading", state: "loading" }));
    expect(loading).toContain("ti ti-loader-2");
    expect(loading).not.toContain("k2-ill");
  });

  test("lays an inline placeholder out as one row that starts where a sidebar row starts", () => {
    const inline = renderToString(() =>
      createComponent(Placeholder, { description: "No notes yet", icon: "ti ti-file-text", variant: "inline", align: "left" }),
    );
    const rule = (css: string, selector: string) =>
      css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";
    const value = (declarations: string, property: string) =>
      declarations.match(new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+);`))?.[1]?.trim();
    const row = rule(parityCss, '.k2b-ui .k2b-placeholder[data-variant="inline"]');
    const icon = rule(parityCss, '.k2b-ui .k2b-placeholder[data-variant="inline"] .k2b-placeholder__icon');
    const sidebarItem = rule(baseCss, ".k2b-ui .k2b-app-workspace__sidebar-item");
    const sidebarIcon = rule(baseCss, ".k2b-ui .k2b-app-workspace__sidebar-item-icon");

    expect(inline).toContain('data-variant="inline"');
    expect(inline).toContain('data-align="left"');
    expect(value(row, "flex-direction")).toBe("row");
    // An empty sidebar section's line starts where the first row would.
    expect(inline).not.toContain("<i");
    expect(value(row, "padding")).toBeDefined();
    expect(value(row, "padding")).toBe(value(sidebarItem, "padding"));
    expect(value(row, "gap")).toBe(value(sidebarItem, "gap"));
    expect(value(icon, "width")).toBe(value(sidebarIcon, "width"));
  });

  test("dot strip keeps its slots, fills from the left and names its counts", () => {
    const strip = (props: Parameters<typeof DotStrip>[0]) => renderToString(() => createComponent(DotStrip, props));
    const growing = strip({ dots: ["accent", "warning", "muted"], length: 5, label: "2 of 5 checked", selected: 0 });
    expect(growing).toContain('role="img"');
    expect(growing).toContain('aria-label="2 of 5 checked"');
    expect(growing.match(/class="k2b-dot-strip__dot[ "]/g)).toHaveLength(5);
    expect(growing.match(/data-state="pending"/g)).toHaveLength(2);
    expect(growing).toContain('data-state="accent" data-selected=""');
    expect(growing).toContain("--k2b-dot-strip-columns:5");
    const waiting = strip({ dots: ["accent"], length: 3, waiting: true, label: "Waiting", columns: 25, size: "lg" });
    expect(waiting.match(/data-state="waiting"/g)).toHaveLength(3);
    expect(waiting).toContain('data-size="lg"');
    expect(waiting).toContain("--k2b-dot-strip-columns:25");
    const ai = strip({ dots: ["ai", "danger"], length: 1, label: "Two" });
    expect(ai.match(/class="k2b-dot-strip__dot[ "]/g)).toHaveLength(2);
    // Only the AI tone uses the AI palette, through its own `-ai` class.
    expect(ai.match(/k2b-dot-strip__dot-ai/g)).toHaveLength(1);
  });

  test("dot strip draws bars and places, and turns into a list of links with a name per run", () => {
    const strip = (props: Parameters<typeof DotStrip>[0]) => renderToString(() => createComponent(DotStrip, props));
    const runs = strip({
      dots: ["success", "danger", "muted", "running"],
      variant: "bar",
      size: "lg",
      label: "Last 4 runs: 1 failed",
      links: ["#run-1", "#run-2", undefined, "#run-4"],
      dotLabels: ["Run 1: succeeded", "Run 2: failed", "Run 3: skipped", "Run 4: running"],
    });
    expect(runs).toContain('data-variant="bar"');
    expect(runs).toContain('role="list"');
    // Every run is a list item; a linked one holds a real link, one tab stop on the newest.
    expect(runs.match(/<span class="k2b-dot-strip__place" role="listitem">/g)).toHaveLength(4);
    expect(runs.match(/<a class="k2b-dot-strip__target"/g)).toHaveLength(3);
    expect(runs).toContain('href="#run-2" aria-label="Run 2: failed" data-dot-index="1" tabindex="-1"');
    expect(runs).toContain('href="#run-4" aria-label="Run 4: running" data-dot-index="3" tabindex="0"');
    // A run without a link stays a named mark.
    expect(runs).toContain('<span class="k2b-dot-strip__target" role="img" aria-label="Run 3: skipped">');
    // The running mark draws in the AI palette, through its own `-ai` class.
    expect(runs).toContain('class="k2b-dot-strip__dot k2b-dot-strip__dot-ai" data-state="running"');
    const places = strip({ dots: ["accent", "muted"], variant: "slot", label: "Runner: 1 of 2 places taken" });
    expect(places).toContain('data-variant="slot"');
    expect(places).toContain('role="img"');
  });

  test("change list shows bare signs on one edge with quiet marks, and keeps its icon chips by default", () => {
    const list = (props: Parameters<typeof ChangeList>[0]) => renderToString(() => createComponent(ChangeList, props));
    const version = list({
      label: "What changes",
      marker: "sign",
      items: [
        { tone: "add", content: "May save files", marks: [{ label: "needs approval", icon: "ti ti-eye" }] },
        { tone: "remove", content: "May no longer mark conversations" },
        { tone: "same", content: "5 more stay the same." },
      ],
    });
    expect(version).toContain('data-marker="sign"');
    expect(version).toContain("ti ti-plus k2b-change-list__icon");
    expect(version).toContain("ti ti-minus k2b-change-list__icon");
    expect(version).toContain("ti ti-equal k2b-change-list__icon");
    expect(version).toContain(
      '<span class="k2b-change-list__mark" data-tone="neutral"><i class="ti ti-eye" aria-hidden="true"></i>needs approval</span>',
    );
    // The bare sign is hidden; its meaning is read first.
    expect(version).toContain('<span class="k2b-sr-only">New: </span>');
    expect(version).toContain('<span class="k2b-sr-only">Dropped: </span>');
    expect(version).toContain('<span class="k2b-sr-only">Unchanged: </span>');
    const access = list({ label: "What changes", items: [{ tone: "add", icon: "ti ti-user-plus", content: "Tom gets Edit" }] });
    expect(access).toContain('data-marker="icon"');
    expect(access).toContain("ti ti-user-plus k2b-change-list__icon");
    expect(access).not.toContain("k2b-sr-only");
  });

  test("progress ring draws a rounded, clamped share and marks warning and danger beyond colour", () => {
    const ring = (props: Parameters<typeof ProgressRing>[0]) => renderToString(() => createComponent(ProgressRing, props));
    const quiet = ring({ value: 41.6 });
    expect(quiet).toContain('stroke-dasharray="42 100"');
    expect(quiet).toContain('data-tone="info"');
    expect(quiet).toContain('aria-hidden="true"');
    expect(quiet).not.toContain("role=");
    expect(quiet).not.toContain("k2b-progress-ring__mark");
    expect(ring({ value: 140 })).toContain('stroke-dasharray="100 100"');
    expect(ring({ value: Number.NaN })).toContain('stroke-dasharray="0 100"');
    expect(ring({ value: 90, tone: "warning" })).toContain('<circle class="k2b-progress-ring__mark"');
    expect(ring({ value: 100, tone: "danger" })).toContain('<path class="k2b-progress-ring__mark"');
    // The app colour carries no state, so it adds no mark.
    const accent = ring({ value: 60, tone: "accent" });
    expect(accent).toContain('data-tone="accent"');
    expect(accent).not.toContain("k2b-progress-ring__mark");
    const named = ring({ value: 35, label: "Storage used" });
    expect(named).toContain('role="progressbar"');
    expect(named).toContain('aria-label="Storage used"');
    expect(named).toContain('aria-valuenow="35"');
    expect(named).not.toContain("aria-hidden");
  });

  test("rounds and clamps determinate progress", () => {
    const progress = renderToString(() =>
      createComponent(ProgressBar, { value: 41.6, label: "Upload", size: "xs", tone: "success", showValue: true }),
    );
    const clamped = renderToString(() => createComponent(ProgressBar, { value: 140, label: "Upload" }));
    const invalid = renderToString(() => createComponent(ProgressBar, { value: Number.NaN, label: "Upload" }));

    expect(progress).toContain('aria-valuenow="42"');
    expect(progress).toContain('data-size="xs"');
    expect(progress).toContain('data-tone="success"');
    expect(progress).toContain("42%");
    expect(clamped).toContain('aria-label="Upload"');
    expect(clamped).toContain('aria-valuenow="100"');
    expect(invalid).toContain('aria-valuenow="0"');
  });

  test("renders the semantic status vocabulary and truncatable labels", () => {
    const chip = renderToString(() => createComponent(StatusBadge, { label: "Healthy", tone: "ok" }));
    const dot = renderToString(() =>
      createComponent(StatusBadge, { label: "Running a long task", tone: "running", variant: "dot", title: "Current state" }),
    );
    const text = renderToString(() => createComponent(StatusBadge, { label: "Offline", tone: "error", variant: "text", icon: null }));

    const info = renderToString(() => createComponent(StatusBadge, { label: "Info", tone: "info" }));
    expect(info).toContain('data-tone="info"');
    expect(info).toContain("ti ti-info-circle");
    expect(chip).toContain("ti ti-check");
    expect(chip).toContain('data-variant="chip"');
    expect(dot).toContain("k2b-status-badge__dot");
    expect(dot).toContain('title="Current state"');
    expect(dot).toContain("k2b-status-badge__label");
    expect(text).not.toContain("ti ti-alert-circle");
  });

  test("keeps the width of every possible label so the dot holds one place", () => {
    const html = renderToString(() =>
      createComponent(StatusBadge, { label: "Running", tone: "ok", variant: "dot", labels: ["Running", "Not started"] }),
    );
    expect(html).toContain(`class="k2b-status-badge__label" data-reserve><span>Running</span>`);
    // The alternatives only take room; screen readers hear the one current word.
    expect(html).toContain('<span aria-hidden="true">Not started</span>');
    expect(renderToString(() => createComponent(StatusBadge, { label: "Running", tone: "ok", variant: "dot" }))).not.toContain(
      "data-reserve",
    );
  });

  test("renders responsive stat grids and prevents nested accent links", () => {
    const html = renderToString(() =>
      createComponent(StatGrid, {
        columns: 7 as unknown as 6,
        title: "Service",
        action: { label: "Details", href: "/details" },
        surface: "muted",
        children: createComponent(StatCell, {
          label: "Latency",
          value: "42 ms",
          valueClass: "latency-warning",
          sub: "p95",
          href: "/latency",
          trend: [10, 30, 20, 42],
          accent: { tone: "amber", icon: "ti ti-alert-triangle", text: "high" },
        }),
      }),
    );

    // An out-of-range column count falls back to the four-tile row; the grid is no frame, each tile is.
    expect(html).toContain('data-columns="4"');
    expect(html).toContain('<section class="k2b-stat-grid');
    expect(html).not.toContain("k2b-paper");
    expect(html).toContain('data-surface="muted"');
    expect(html).toContain('href="/details"');
    expect(html).toContain('href="/latency"');
    expect(html).toContain("latency-warning");
    expect(html).toContain("k2b-stat-cell__trend");
  });

  test("a plain grid sets flat figures through its context and leaves tiles unchanged", () => {
    const tiles = renderToString(() =>
      createComponent(StatGrid, {
        get children() {
          return createComponent(StatCell, { label: "Open", value: 128, tone: "amber" });
        },
      }),
    );
    const plain = renderToString(() =>
      createComponent(StatGrid, {
        variant: "plain",
        surface: "muted",
        columns: 4,
        get children() {
          return [
            createComponent(StatCell, { label: "Open", value: 128, sub: "38 % of stock" }),
            createComponent(StatCell, {
              label: "Overdue",
              value: 3,
              tone: "amber",
              accent: { tone: "amber", icon: "ti ti-alert-triangle", text: "oldest for 2 days" },
            }),
            createComponent(StatCell, {
              label: "Done",
              value: 212,
              delta: { value: 0.082, better: "up" },
              compare: { label: "Last week", value: 196 },
            }),
          ];
        },
      }),
    );

    // Without the prop the grid says it is tiles and every cell stays exactly the tile it was.
    expect(tiles).toContain('data-variant="tiles"');
    expect(tiles).toContain('class="k2b-stat-cell" data-size="md" data-surface="white"');
    expect(tiles).not.toContain('data-tone="amber"');
    // A plain cell has no surface, and its tone reaches the cell so the figure and third line can carry it.
    expect(plain).toContain('data-variant="plain"');
    expect(plain).toContain('class="k2b-stat-cell" data-size="md" data-variant="plain"');
    expect(plain).not.toContain('class="k2b-stat-cell" data-size="md" data-surface');
    expect(plain).toContain('data-variant="plain" data-tone="amber"');
    // The change stands on the third line, after the figure, not beside it.
    const done = plain.slice(plain.indexOf(">Done<"));
    expect(done.indexOf("k2b-stat-cell__delta")).toBeGreaterThan(done.indexOf("k2b-stat-cell__support"));
    expect(parityCss).toContain(
      '.k2b-ui .k2b-stat-grid[data-variant="plain"] > .k2b-stat-grid__body > .k2b-stat-cell[data-variant="plain"][data-tone="amber"]',
    );
  });

  test("sizes stat cells through the grid context so sub lines scale too", () => {
    // The getter mirrors what JSX children compile to: the cell must render
    // inside StatGrid's providers, or it never sees the grid's size.
    const html = renderToString(() =>
      createComponent(StatGrid, {
        size: "sm",
        columns: 3,
        get children() {
          return createComponent(StatCell, { label: "Runs", value: 4, sub: "today" });
        },
      }),
    );

    expect(html).toContain('data-columns="3"');
    expect(html).toContain('class="k2b-stat-cell" data-size="sm"');
    expect(html).toContain('class="k2b-stat-cell__label" data-size="sm"');
    // The support line scales with the cell, so the rule must key off the cell.
    expect(parityCss).toContain('.k2b-ui .k2b-stat-cell[data-size="sm"] .k2b-stat-cell__support');
  });

  test("lets a stat cell on its own wrap its text instead of truncating it", () => {
    const cell = (wrap?: boolean) =>
      renderToString(() =>
        createComponent(StatGrid, {
          columns: 1,
          get children() {
            return createComponent(StatCell, { label: "Deploys", value: "All checks passed", sub: "Compared with last week", wrap });
          },
        }),
      );

    expect(cell(true)).toContain('class="k2b-stat-cell" data-size="md" data-surface="white" data-wrap="true"');
    expect(cell()).not.toContain("data-wrap");
    expect(parityCss).toContain(
      ".k2b-ui .k2b-stat-cell[data-wrap] :is(.k2b-stat-cell__main, .k2b-stat-cell__support) { height: auto; flex-wrap: wrap; }",
    );
  });

  test("a change badge carries arrow, sign and a spoken rating only when better is known", () => {
    const cell = (props: Record<string, unknown>, locale = "de") =>
      renderToString(() =>
        createComponent(LocaleProvider, {
          locale,
          get children() {
            return createComponent(StatCell, { label: "Abonnenten", value: "48.210", ...props } as never);
          },
        }),
      );
    const up = cell({ delta: { value: 0.082, better: "up" }, compare: { label: "Vormonat", value: 44560 } });
    expect(up).toMatch(/class="k2b-stat-cell__delta" data-tone="good" role="img" aria-label="\+8,2\s%\sgegenüber Vormonat, besser"/);
    expect(up).toContain("ti-trending-up");
    expect(up).toContain("Vormonat 44.560");
    const worse = cell({ delta: { value: -0.006, unit: "points", better: "up" } });
    expect(worse).toMatch(/data-tone="bad" role="img" aria-label="\u22120,6 Pkt\., schlechter"/);
    expect(worse).toContain("ti-trending-down");
    const fewerIsBetter = cell({ delta: { value: -0.125, better: "down" } });
    expect(fewerIsBetter).toContain('data-tone="good"');
    const unrated = cell({ delta: { value: 0.031 } }, "en");
    expect(unrated).toMatch(/data-tone="neutral" role="img" aria-label="\+3\.1%"/);
    expect(unrated).not.toMatch(/better|worse/);
    // A change that rounds to zero is shown, pointed and rated as no change.
    const tiny = cell({ delta: { value: -0.00001, unit: "points", better: "up" } });
    expect(tiny).toMatch(/data-tone="neutral" role="img" aria-label="0,0 Pkt\."/);
    expect(tiny).toContain("ti-minus");
    const flat = cell({ delta: { value: 0, better: "up" } });
    expect(flat).toContain('data-tone="neutral"');
    expect(flat).toContain("ti-minus");
  });

  test("a tile keeps its three rows in every state", () => {
    const cell = (props: Record<string, unknown>) =>
      renderToString(() =>
        createComponent(StatCell, { label: "Orders", value: "1,204", size: "lg", icon: "ti ti-box", tone: "blue", ...props } as never),
      );
    for (const html of [
      cell({}),
      cell({ status: "loading" }),
      cell({ status: "error", onRetry: () => undefined }),
      cell({ stale: "As of 09:12 · not current", onRetry: () => undefined }),
      cell({ value: null, sub: "Nothing counted in this period" }),
    ]) {
      expect(html).toContain("k2b-stat-cell__head");
      expect(html).toContain("k2b-stat-cell__main");
      expect(html).toContain("k2b-stat-cell__support");
      expect(html).toContain('class="k2b-stat-cell__icon k2b-icon-tile" data-tone="blue"');
    }
    expect(cell({ status: "loading" })).toContain('aria-busy="true"');
    expect(cell({ status: "loading" })).not.toContain("1,204");
    expect(cell({ status: "error", onRetry: () => undefined })).toContain("Try again");
    expect(cell({ status: "error" })).not.toContain("<button");
    expect(cell({ stale: "As of 09:12 · not current", onRetry: () => undefined })).toContain("Reload");
    // The empty figure is the shared empty dash "—" (as in Format and DataTable), named for screen readers; it stays
    // inside the value row, so the tile keeps its three rows (#2896).
    expect(cell({ value: null, sub: "Nothing counted in this period" })).toMatch(
      /data-empty="true"[^>]*><span role="img" aria-label="No value">—<\/span><\/span><\/div><div class="k2b-stat-cell__support">/,
    );
    // An empty tile draws no trend, so it keeps the height of the tile with data and of the loading tile.
    expect(cell({ value: null, sub: "Nothing counted in this period", trend: [1, 2, 3] })).not.toContain("k2b-stat-cell__trend");
    // A link tile is no link while it loads or failed.
    expect(cell({ href: "/orders", status: "loading" })).not.toContain('href="/orders"');
    // A stale tile with "Reload" is no link, so the button never sits inside an anchor.
    expect(cell({ href: "/orders", stale: "As of 09:12", onRetry: () => undefined })).not.toContain('href="/orders"');
    expect(cell({ href: "/orders", stale: "As of 09:12" })).toContain('href="/orders"');
    expect(parityCss).toContain('.k2b-ui .k2b-stat-cell[data-size="lg"]:not([data-wrap]) { min-height: 8.5rem; }');
  });

  test("ships focus, responsive, dark, and reduced-motion parity hooks", () => {
    expect(parityCss).toContain(":focus-visible");
    expect(parityCss).toContain("@media (min-width: 64rem)");
    expect(parityCss).toContain(".dark .k2b-ui");
    expect(parityCss).toContain("@media (prefers-reduced-motion: reduce)");
  });

  test("keeps the Cloud chrome that earlier ports dropped", () => {
    // Every Paper is an island: it reads the one island hook, which each layer sets (layers and shadows).
    // A key-figure tile and a dashboard panel are islands of their own and read the same hook.
    for (const selector of [".k2b-paper", ".k2b-stat-cell", ".k2b-dashboard-panel"]) {
      const rule = parityCss.match(new RegExp(`\\.k2b-ui \\${selector} \\{[^}]*\\}`))?.[0] ?? "";
      expect(rule).toContain("box-shadow: var(--k2b-island-shadow)");
    }
    for (const selector of [".k2b-link-card", ".k2b-stat-grid", ".k2b-widget"]) {
      const rule = parityCss.match(new RegExp(`\\.k2b-ui \\${selector} \\{[^}]*\\}`))?.[0] ?? "";
      expect(rule).not.toContain("box-shadow:");
    }
    // Link cards and widget headers leave the chip fill to the shared icon tile.
    expect(parityCss).not.toMatch(/\.k2b-link-card__icon \{[^}]*background:/);
    expect(parityCss).not.toMatch(/\.k2b-widget__icon \{[^}]*background:/);
    // `.state-placeholder[data-variant="panel"]` is 13rem/1.5rem, not 14rem/2rem.
    expect(parityCss).toContain('.k2b-placeholder[data-variant="panel"] { min-height: 13rem;');
    // Each key figure is its own framed tile (F2); a muted grid tints the tiles.
    expect(parityCss).toMatch(
      /\.k2b-ui \.k2b-stat-cell \{[^}]*border: 1px solid color-mix\(in srgb, var\(--k2b-border\) 72%, transparent\)/,
    );
    expect(parityCss).toContain(
      '.k2b-ui .k2b-stat-cell[data-surface="muted"] { background: var(--k2b-surface-muted); box-shadow: 0 0 #0000; }',
    );
    // ProgressBar is a row: track then optional readout.
    expect(parityCss).toMatch(/\.k2b-progress \{[^}]*flex-direction: row/);
    // WidgetHero is a bare block inside the widget body, not a tinted card.
    expect(parityCss).toMatch(/\.k2b-widget-hero \{[^}]*background: transparent/);
  });

  test("declares every dark rule in all three supported theme forms", () => {
    const incomplete: string[] = [];

    // Every stylesheet that styles a surface or widget — index.css establishes
    // the three accepted forms (`[data-theme="dark"]`, `.k2b-dark`, `.dark`
    // ancestor) and a rule that ships only one of them silently skips consumers
    // using the other two.
    for (const file of stylesheets.filter((name) => ownedSelectorFiles.has(name))) {
      const css = readFileSync(resolve(stylesDir, file), "utf8");
      for (const rule of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
        const selectors = splitTopLevel(rule[1]?.replace(/\/\*[\s\S]*?\*\//g, "") ?? "", ",")
          .map((raw) => raw.split(/\s+/).filter(Boolean).join(" "))
          .filter(Boolean);
        for (const selector of selectors) {
          if (!selector.startsWith(".dark .k2b-ui")) continue;
          const rest = selector.slice(".dark .k2b-ui".length);
          const attribute = `.k2b-ui[data-theme="dark"]${rest}`;
          const className = `.k2b-ui.k2b-dark${rest}`;
          if (!selectors.includes(attribute)) incomplete.push(`${file}: missing ${attribute}`);
          if (!selectors.includes(className)) incomplete.push(`${file}: missing ${className}`);
        }
      }
    }

    expect(incomplete).toEqual([]);
  });

  test("declares each surfaces/widgets selector in exactly one stylesheet", () => {
    const owned =
      /^[a-z]*\.k2b-(paper|avatar|link-card|not-found|notice-card|notice-grid|placeholder|progress|stat-grid|stat-cell|status-badge|widget)/;
    const themePrefix = /^(\.k2b-ui\[data-theme="dark"\]|\.k2b-ui\.k2b-dark|\.dark \.k2b-ui|\.k2b-ui) /;
    const owners = new Map<string, Set<string>>();

    for (const file of stylesheets) {
      const css = readFileSync(resolve(stylesDir, file), "utf8");
      for (const rule of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
        const selectors = rule[1]?.replace(/\/\*[\s\S]*?\*\//g, "").trim() ?? "";
        if (!selectors || selectors.startsWith("@")) continue;
        for (const raw of splitTopLevel(selectors, ",")) {
          const scoped = raw.split(/\s+/).filter(Boolean).join(" ").replace(themePrefix, "");
          // `.k2b-data-panel > .k2b-placeholder` is composition: the container's
          // stylesheet owns it. Only rules headed by one of our own components
          // count, and the light/dark forms of one rule collapse to one key.
          if (!owned.test(scoped.split(/[\s>]/)[0] ?? "")) continue;
          const seen = owners.get(scoped) ?? new Set<string>();
          seen.add(file);
          owners.set(scoped, seen);
        }
      }
    }

    const shared = [...owners].filter(([, files]) => files.size > 1).map(([selector]) => selector);
    expect(shared).toEqual([]);
    expect(owners.size).toBeGreaterThan(40);
  });

  test("emits no inline Tailwind utility classes — the bundle ships none", () => {
    const rendered = [
      renderToString(() => createComponent(Paper, { children: "P" })),
      renderToString(() => createComponent(LinkCard, { href: "/a", title: "A", description: "B", icon: "ti ti-x", color: "blue" })),
      renderToString(() => createComponent(NotFoundState, { code: "404", title: "Gone", action: { label: "Home", href: "/" } })),
      renderToString(() => createComponent(NoticeCard, { title: "T", detail: "D", tone: "warning" })),
      renderToString(() => createComponent(Placeholder, { title: "T", description: "D", state: "loading", surface: "paper" })),
      renderToString(() => createComponent(ProgressBar, { value: 50, label: "Progress", showValue: true })),
      renderToString(() => createComponent(StatusBadge, { label: "L", tone: "ok" })),
      renderToString(() =>
        createComponent(StatGrid, { columns: 2, title: "T", children: createComponent(StatCell, { label: "L", value: 1, sub: "s" }) }),
      ),
    ].join("");

    const foreign = [...rendered.matchAll(/class="([^"]*)"/g)]
      .flatMap((attribute) => (attribute[1] ?? "").split(/\s+/).filter(Boolean))
      .filter((token) => !/^(k2b-|ti$|ti-)/.test(token));

    expect(foreign).toEqual([]);
  });
});

test("empty, no results, and no access remain quiet, with chips only on stacked placeholders", () => {
  for (const [state, icon] of [
    ["empty", undefined],
    ["no-results", "ti ti-search-off"],
    ["no-access", "ti ti-lock"],
  ] as const) {
    const html = renderToString(() => createComponent(Placeholder, { state }));
    expect(html).toContain(`data-state="${state}"`);
    expect(html).not.toContain("role=");
    expect(html).not.toContain("aria-live");
    if (icon) {
      expect(html).toContain(icon);
      expect(html).toContain("k2b-icon-tile");
    } else expect(html).not.toContain("k2b-placeholder__icon");
    const inline = renderToString(() => createComponent(Placeholder, { state, variant: "inline", icon: "ti ti-inbox" }));
    expect(inline).not.toContain("k2b-icon-tile");
  }
});

test("load errors append a localized Try again button after the owner's action", () => {
  for (const [locale, label] of [
    ["en", "Try again"],
    ["de", "Erneut versuchen"],
  ]) {
    const html = renderToString(() =>
      createComponent(LocaleProvider, {
        locale: locale!,
        get children() {
          return createComponent(Placeholder, { state: "error", action: "Other recovery", onRetry: () => {} });
        },
      }),
    );
    expect(html).toContain(label!);
    expect(html).toContain('type="button"');
    expect(html).toContain('data-size="sm"');
    expect(html).toContain('data-variant="secondary"');
    expect(html.indexOf("Other recovery")).toBeLessThan(html.indexOf(label!));
  }
  const idle = renderToString(() => createComponent(Placeholder, { onRetry: () => {} }));
  expect(idle).not.toContain("Try again");
});

test("Skeleton only renders caller-sized decorative geometry", () => {
  const html = renderToString(() => createComponent(Skeleton, { class: "h-10 w-full" }));
  expect(html).toContain('class="k2b-skeleton h-10 w-full"');
  expect(html).toContain('aria-hidden="true"');
  expect(html).not.toMatch(/role=|aria-live|tabindex|button/);
});

test("absolute changes keep the saved measure's amount and unit in the shared delta badge", () => {
  const html = renderToString(() =>
    createComponent(StatCell, {
      label: "Revenue",
      value: "€42.00",
      delta: { value: 12, unit: "absolute", better: "up", format: { style: "currency", currency: "EUR", decimals: 2 } },
      compare: { label: "Last month", value: "€30.00" },
    }),
  );
  expect(html).toContain("k2b-stat-cell__delta");
  expect(html).toContain("+€12.00");
  expect(html).toContain('data-tone="good"');
  expect(html).toContain("Last month");
  expect(html).not.toContain("1,200");
});
