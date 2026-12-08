import { describe, expect, test } from "bun:test";
import { withCoreStylesheet } from "@k2b/cloud/ssr/testing";
import { LocaleProvider } from "@k2b/ui";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import "../../ssr-test-plugin";
import type { PublicSection, PublicStatus } from "../../../contracts";
import { venueMessages } from "../../../messages";
import { cafe, guestStates, saturdayAt, statusAt } from "./guest-page.browser-fixture";

const { MinimalLayout } = await import("@k2b/cloud/ssr");
const { GuestPage, GuestUnavailable, guestReception, feedbackReception, venueIconName } = await import("./guest-page");
const { linkIcon, linkTarget } = await import("./guest-page.port");
const { formatPhone } = await import("../../../phone-format");
const { GuestFeedbackPage } = await import("./feedback/guest-feedback-page");

const de = venueMessages.resolve(["de"]).t;
const feedbackUrl = (status: PublicStatus) => `/app/venue/public/${status.venue.id}/feedback`;

const render = (locale: string, content: () => JSX.Element) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return content();
      },
    }),
  );
const guest = (status: PublicStatus, locale = "de") => render(locale, () => createComponent(GuestPage, { status }));
const feedback = (status: PublicStatus | null) =>
  render("de", () => createComponent(GuestFeedbackPage, { status, backUrl: "/app/venue/public/Cafe01" }));

type Reception = NonNullable<Parameters<typeof MinimalLayout>[0]["reception"]>;

/** The page as the server sends it in the Empfang frame beside a Core that serves v2.css. */
const framed = (reception: Reception, content: () => JSX.Element) =>
  withCoreStylesheet(() => {
    const page: Record<string, unknown> = {};
    const context = {
      get: (key: string) => (key === "page" ? page : key === "runtime" ? { apps: [] } : undefined),
      req: { raw: { headers: new Headers({ "Accept-Language": "de" }), url: "https://cloud.example.test/app/venue/public/Cafe01" } },
    } as unknown as Parameters<typeof MinimalLayout>[0]["c"];
    return renderToString(() =>
      createComponent(MinimalLayout, {
        c: context,
        ui: "v2",
        reception,
        get children() {
          return content();
        },
      }),
    );
  });

const text = (html: string) =>
  html
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ");

/** The status's words: the block that says now, at the top of the main column. */
const hero = (status: PublicStatus, locale = "de") => {
  const html = guest(status, locale);
  const at = html.indexOf('<div class="vg-status"');
  return text(html.slice(at, html.indexOf("</div>", at))).trim();
};

/** The main tag of the framed page: where the venue's colour sits. */
const column = (html: string) => html.match(/<main[^>]*>/)?.[0] ?? "";

describe("Venue guest page: the status says now in one statement", () => {
  test("open: until when, and what comes after a closed tomorrow", () => {
    expect(hero(guestStates.open())).toBe("Geöffnet bis 15:00 Morgen geschlossen · Montag ab 08:00");
  });

  test("opens later today: when, today's window and the next day", () => {
    expect(hero(guestStates.later())).toBe("Öffnet um 10:00 Heute 10:00–15:00 · Montag ab 08:00");
  });

  test("closed for the day: when it opens next, with its date", () => {
    expect(hero(guestStates.closed())).toBe("Geschlossen Öffnet Montag, 30. Nov. um 08:00");
  });

  test("a closure today names the hours it replaces and its reason", () => {
    expect(hero(guestStates.exception())).toBe("Heute geschlossen Statt 10:00–15:00 · Inventur Öffnet Montag, 30. Nov. um 08:00");
  });

  test("a special opening today, an end at midnight, and the next open day after a closed one", () => {
    expect(hero(guestStates.worst())).toStartWith(
      "Geöffnet bis 23:00 Sonderöffnung 18:00–23:00 · Lange Nacht der Wissenschaften – mit Live-Musik im Innenhof und Führungen durch das Haus Morgen 10:00–13:00",
    );
    // the bar's Wednesday is a private party: the next opening is Thursday, and its night ends at 24:00
    expect(hero(guestStates.bar())).toBe("Öffnet um 20:00 Heute 20:00–24:00 · Donnerstag ab 20:00");
    expect(hero(statusAt(cafe, saturdayAt("14:00"), { sections: [] }))).toStartWith("Geöffnet bis 15:00");
    // the mockup's café on a Monday at noon
    expect(hero(guestStates.mockup())).toBe("Geöffnet bis 15:00 Morgen 08:00–15:00");
  });

  test("a venue without hours says once that nothing is planned", () => {
    const none = statusAt({ ...cafe, rules: [], changes: [] }, saturdayAt("12:00"));
    const words = text(guest(none));
    expect(words.split("In den nächsten zwei Wochen ist keine Öffnung geplant.").length - 1).toBe(1);
    expect(words).not.toContain("Öffnungszeiten");
    expect(words).not.toContain("Geänderte Zeiten");
  });

  test("speaks English on an English request", () => {
    expect(hero(guestStates.open(), "en")).toBe("Open until 15:00 Closed tomorrow · Monday from 08:00");
    expect(hero(guestStates.closed(), "en")).toBe("Closed Opens Monday, Nov 30 at 08:00");
  });
});

describe("Venue guest page: content and facts", () => {
  test("reads the status, the sections in the admin's order, then the week, the changed hours and the links", () => {
    const status = guestStates.open();
    const words = text(guest(status));
    const content = status.sections.filter((section) => section.kind !== "links").map((section) => section.title);
    const places = ["Geöffnet", ...content, "Öffnungszeiten", "Geänderte Zeiten", "Kontakt und Wege"].map((title) => words.indexOf(title));
    expect(places.every((place) => place >= 0)).toBe(true);
    expect(places).toEqual(places.toSorted((a, b) => a - b));
    for (const line of ["Linsen-Dal mit Basmatireis", "Rote Linsen, Kokosmilch, frischer Koriander", "vegan · Allergene: 9", "4,20 €"])
      expect(words).toContain(line);
    expect(words).toContain("Mo 08:00–18:00");
    expect(words).toContain("So Geschlossen");
  });

  test("the changed hours start tomorrow: today stands in the status only", () => {
    const words = text(guest(guestStates.worst()));
    expect(words.split("Lange Nacht der Wissenschaften").length - 1).toBe(1);
    // the reason follows the state on its line
    expect(words).toContain("Mo., 30. Nov. Geschlossen · Grundreinigung");
    expect(words).toContain("Mi., 9. Dez. 08:00–10:00 · Frühstück für Erstsemester");
    // today's row shows the special opening instead of the regular Saturday
    expect(words).toContain("Sa 18:00–23:00");
    // windows with minutes stand one under the other, the day's note under them
    expect(words).toContain("Mo 11:30–14:00 17:00–22:00 Mittagstisch");
  });

  test("several windows on full hours read short on one line, as the mockup writes them", () => {
    expect(text(guest(guestStates.mockup()))).toContain("Do 08–15, 17–20");
  });

  test("a day with a break draws both windows on its track, a closed day none", () => {
    const html = guest(guestStates.breaks());
    const bars = (html.match(/class="vg-bar"[^>]*>([\s\S]*?)<\/span>/g) ?? []).map((bar) => bar.match(/<i /g)?.length ?? 0);
    // Monday to Thursday with a break, Friday and Saturday whole, Sunday closed
    expect(bars).toEqual([2, 2, 2, 2, 1, 1, 0]);
  });

  test("a closure today marks today's row in warn", () => {
    const html = guest(guestStates.exception());
    expect(html).toMatch(/aria-current="date"[^>]*>[\s\S]*?title="Samstag"[^>]*>Sa<[\s\S]*?class="vg-t vg-warn"[^>]*>Geschlossen</);
  });

  test("links lead only where visitors can follow them, each with the sign of its kind", () => {
    const links: PublicSection = {
      ...cafe.sections.at(-1)!,
      content: {
        links: [
          { label: "Sneaky", href: "javascript:alert(1)" },
          { label: "Bare host", href: "www.cafe.example.org" },
          { label: "Formular", href: "/app/grids/forms/Form01" },
          { label: "Anrufen", href: "tel:+493012345678" },
        ],
      },
    };
    const html = guest(statusAt({ ...cafe, sections: [links] }, saturdayAt("12:00")));
    expect(html).toContain('href="/app/grids/forms/Form01"');
    expect(html).toContain('href="tel:+493012345678"');
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("Sneaky");
    expect(html).not.toContain("Bare host");
    expect(html).toContain("ti-phone");
  });

  test("the venue's description stands under the status", () => {
    const words = text(guest(guestStates.worst()));
    expect(words.indexOf("Café am Tag, Bar am Abend")).toBeGreaterThan(words.indexOf("Morgen 10:00–13:00"));
  });

  test("the venue's name is the page's one h1 for assistive technology; the plate says it to the eye", () => {
    const html = guest(guestStates.open());
    expect(html.match(/<h1[^>]*>/g)).toEqual(['<h1 class="vg-sr">']);
    expect(html).toContain('<h1 class="vg-sr">Campus-Café Nord</h1>');
  });

  test("the guest page is no island: it reads without a script", () => {
    for (const state of ["open", "worst", "nosections"] as const) expect(guest(guestStates[state]())).not.toContain("solid-island");
    expect(render("de", () => createComponent(GuestUnavailable, {}))).not.toContain("solid-island");
  });

  test("an unknown venue shows the page that reveals nothing, with the way to Venues", () => {
    const html = render("de", () => createComponent(GuestUnavailable, {}));
    expect(html).toContain("<h1>Diese Seite ist nicht verfügbar</h1>");
    const words = text(html);
    expect(words).toContain("Der Link stimmt nicht mehr");
    expect(words).toContain("Standorte öffnen");
  });
});

describe("Venue guest pages in the Empfang frame: the column, the plate and the venue's colour", () => {
  test("the guest page takes the wide column while its side has something, else the document column; the unknown venue the form", () => {
    expect(guestReception(guestStates.open(), "/f", de).width).toBe("wide");
    // the week alone fills the side
    expect(guestReception(guestStates.nosections(), "/f", de).width).toBe("wide");
    expect(guestReception(statusAt({ ...cafe, rules: [], changes: [], sections: [] }, saturdayAt("12:00")), "/f", de).width).toBe(
      "document",
    );
    expect(guestReception(null, "/f", de)).toEqual({ width: "form" });
    expect(feedbackReception(null, de, "de")).toEqual({ width: "form" });
  });

  test("“Bewerten” is the plate's one action while the venue takes feedback, and leads to its feedback page", () => {
    const status = guestStates.open();
    expect(guestReception(status, feedbackUrl(status), de).plate?.action).toEqual({
      label: "Bewerten",
      href: "/app/venue/public/Cafe01/feedback",
      icon: "star",
    });
    expect(guestReception(guestStates.nofeedback(), "/f", de).plate?.action).toBeUndefined();
    // the feedback page's plate has no action, and says the state of now under the name
    const plate = feedbackReception(status, de, "de").plate;
    expect(plate?.action).toBeUndefined();
    expect(plate?.meta).toBe("Geöffnet bis 15:00");
    expect(feedbackReception(guestStates.closed(), de, "de").plate?.meta).toBe("Geschlossen");
    expect(feedbackReception(guestStates.later(), de, "de").plate?.meta).toBe("Öffnet um 10:00");
    // the guest page's plate has no line under the name (mockup v3)
    expect(guestReception(status, "/f", de).plate?.meta).toBeUndefined();
  });

  test("the plate leads with the venue's square mark: its logo, or its icon on its colour", () => {
    expect(guestReception(guestStates.open(), "/f", de).plate?.mark).toEqual({
      icon: "cup",
      image: cafe.venue.logoBase64!,
      color: "#c2410c",
    });
    expect(guestReception(guestStates.bar(), "/f", de).plate?.mark).toEqual({ icon: "glass-full", color: "#9333ea" });
  });

  test("both pages stand in the venue's colour, worked out on the server, with “Bewerten” and the mark on the plate", async () => {
    const status = guestStates.open();
    const page = await framed(guestReception(status, feedbackUrl(status), de), () => createComponent(GuestPage, { status }));
    const form = await framed(feedbackReception(status, de, "de"), () =>
      createComponent(GuestFeedbackPage, { status, backUrl: "/app/venue/public/Cafe01" }),
    );
    for (const html of [page, form]) {
      expect(column(html)).toContain("data-k2-accent");
      expect(column(html)).toContain("--k2-app:#c2410c");
      expect(column(html)).toMatch(/--k2-primary-ink:#[0-9a-f]{6}/);
      expect(html).toContain('class="minimal-reception-mark"');
    }
    expect(page).toMatch(/<a[^>]*href="\/app\/venue\/public\/Cafe01\/feedback"[^>]*>[\s\S]*?Bewerten/);
    expect(text(form)).toContain("Campus-Café Nord Geöffnet bis 15:00");
  });

  test("a stored colour that is no hex colour leaves the app's colour", async () => {
    for (const accentColor of ["", "orange", "#c2410c80", "#c2410c;color:red"]) {
      const status = statusAt({ ...cafe, venue: { ...cafe.venue, accentColor } }, saturdayAt("12:00"));
      for (const reception of [guestReception(status, "/f", de), feedbackReception(status, de, "de")]) {
        const html = await framed(reception, () => createComponent(GuestPage, { status }));
        expect(column(html)).not.toContain("data-k2-accent");
        expect(column(html)).not.toContain("--k2-app");
      }
    }
  });

  test("the state takes the venue's ink while open, and stays neutral while closed", () => {
    expect(guest(guestStates.open())).toMatch(/class="vg-figure"[^>]*>Geöffnet</);
    expect(guest(guestStates.closed())).toMatch(/class="vg-figure vg-neutral"[^>]*>Geschlossen</);
    expect(guest(guestStates.later())).toMatch(/class="vg-figure vg-neutral"[^>]*>Öffnet um 10:00</);
    // a special opening today is said in the venue's colour, a closure in warn, each after its dot
    expect(guest(guestStates.worst())).toMatch(/class="vg-why vg-app"[^>]*><span class="vg-dot"[^>]*><\/span>Sonderöffnung 18:00–23:00/);
    expect(guest(guestStates.exception())).toMatch(/class="vg-why vg-warn"[^>]*><span class="vg-dot"[^>]*><\/span>Statt 10:00–15:00/);
  });

  test("Venue's stored icon classes give the Mark its bare Tabler name", () => {
    expect(venueIconName("ti ti-cup")).toBe("cup");
    expect(venueIconName("ti ti-building-carousel")).toBe("building-carousel");
    expect(venueIconName("ti-glass-full")).toBe("glass-full");
    expect(venueIconName("ti")).toBe("building-carousel");
    expect(venueIconName('ti ti-x" onload="alert(1)')).toBe("building-carousel");
  });
});

describe("Venue guest page: menu rows and links as the mockup draws them", () => {
  /** The row (`<li>`) whose first line is `title`. */
  const rowOf = (html: string, title: string) => {
    const at = html.indexOf(`>${title}<`);
    return html.slice(html.lastIndexOf("<li", at), html.indexOf("</li>", at));
  };
  /** The row's lines: its name, then each quiet line. */
  const lines = (row: string) => (row.match(/class="vg-(?:n|d)"/g) ?? []).length;

  test("a dish: its name, its description, then its info on a quiet line; the price at the end", () => {
    const html = guest(guestStates.open());
    expect(lines(rowOf(html, "Linsen-Dal mit Basmatireis"))).toBe(3);
    // a dish with only a price keeps one line, its price at the end
    expect(lines(rowOf(html, "Espresso"))).toBe(1);
    expect(rowOf(html, "Espresso")).toContain('<div class="vg-p">1,60 €</div>');
    expect(lines(rowOf(html, "Cappuccino"))).toBe(2);
    // the count stands in the head, on the title's line
    expect(html).toMatch(/<span class="vg-title">Heute auf der Karte<\/span><span class="vg-count">4<\/span>/);
  });

  test("each link leads with its sign on a quiet square and ends with a chevron", () => {
    const html = guest(guestStates.open());
    const links = html.slice(html.indexOf(">Kontakt und Wege<"));
    expect(links.match(/class="vg-mark"/g)?.length).toBe(4);
    expect(links.match(/ti-chevron-right/g)?.length).toBe(4);
    for (const sign of ["map-pin", "phone", "mail", "world"]) expect(links).toContain(`ti ti-${sign}`);
    expect(links.match(/<a class="vg-row" href=/g)?.length).toBe(4);
  });

  test("the week has no head row and an axis under its bars; the changed hours say their window in their head", () => {
    const html = guest(guestStates.open());
    const week = html.slice(html.indexOf('aria-label="Öffnungszeiten"'), html.indexOf('aria-label="Geänderte Zeiten"'));
    expect(week).not.toContain("<th");
    expect(week).not.toContain('role="columnheader"');
    expect(text(week.slice(week.indexOf('class="vg-scale"')))).toContain("6 12 18 24");
    expect(html).toMatch(/<span class="vg-title">Geänderte Zeiten<\/span><span class="vg-count">nächste 30 Tage<\/span>/);
    // a closure says so in warn, a special opening its hours in plain words
    const changes = html.slice(html.indexOf('aria-label="Geänderte Zeiten"'));
    expect(text(changes)).toContain("Fr., 11. Dez. 18:00–23:00 · Weihnachtsmarkt am Campus");
    expect(changes).toMatch(/<span class="vg-what"><b>Geschlossen<\/b>/);
  });

  test("a link's sign follows its kind, and a site plan or map by its label or its address", () => {
    expect(linkIcon("tel:+493012345678")).toBe("phone");
    expect(linkIcon("mailto:team@example.org")).toBe("mail");
    expect(linkIcon("https://campus.example.org/lageplan/n2")).toBe("map-pin");
    expect(linkIcon("https://maps.example.org/?q=Mensa")).toBe("map-pin");
    expect(linkIcon("https://www.example.org/kontakt", "Anfahrt mit Bus und Bahn")).toBe("map-pin");
    expect(linkIcon("https://www.example.org/kontakt", "Directions")).toBe("map-pin");
    expect(linkIcon("https://instagram.example/campuscafenord", "Instagram")).toBe("world");
    // the menu is no map
    expect(linkIcon("https://www.example.org/speisekarte.pdf", "Unsere Karte")).toBe("world");
    expect(linkIcon("/app/grids/forms/Form01", "Formular")).toBe("link");
  });
});

describe("Venue guest page: what a link row names", () => {
  test("a site, with the one path step that names an account; mail and Cloud paths as they are", () => {
    expect(linkTarget("https://instagram.example/campuscafenord")).toBe("instagram.example/campuscafenord");
    expect(linkTarget("https://campus.example.org/lageplan/n2")).toBe("campus.example.org");
    expect(linkTarget("https://kellerbar.example.org/")).toBe("kellerbar.example.org");
    expect(linkTarget("mailto:cafe-nord@example.org")).toBe("cafe-nord@example.org");
    expect(linkTarget("/app/grids/forms/Form01")).toBe("/app/grids/forms/Form01");
  });

  test("a phone number reads as the server writes it, and as stored without a writer", () => {
    expect(linkTarget("tel:+493012345678", formatPhone)).toBe("+49 30 12345678");
    expect(linkTarget("tel:+493012345678")).toBe("+493012345678");
    const status = guestStates.open();
    const html = render("de", () => createComponent(GuestPage, { status, phone: formatPhone }));
    expect(text(html)).toContain("Anrufen +49 30 12345678");
  });
});

describe("Venue feedback page", () => {
  test("the form is the page's one island, and it carries only the venue's id, name and way back", () => {
    const html = feedback(guestStates.open());
    expect(html.match(/<solid-island/g)?.length).toBe(1);
    const props = html.match(/data-file="GuestFeedback\.port\.island\.tsx"><!--ssr-props:(.*?)-->/)?.[1] ?? "";
    expect(props.length).toBeGreaterThan(0);
    expect(props.length).toBeLessThan(600);
    const words = text(html);
    expect(words).toContain("Wie war dein Besuch?");
    expect(words).toContain("Wähle 1 bis 5 Sterne.");
    expect(words).toContain("Höchstens 2.000 Zeichen.");
    expect(html).toContain('maxlength="2000"');
    expect(html).toContain('data-k2-part="Rating"');
    expect(html).toMatch(/<input[^>]*name="rating"/);
  });

  test("a venue that takes no feedback says so without a form, with the way back to its page", () => {
    const closed = { ...guestStates.open(), venue: { ...guestStates.open().venue, feedbackEnabled: false } };
    const html = feedback(closed);
    expect(html).not.toContain("solid-island");
    expect(text(html)).toContain("Feedback ist gerade geschlossen Campus-Café Nord nimmt im Moment keine Bewertungen an.");
    expect(html).toContain("<h1>Feedback ist gerade geschlossen</h1>");
    expect(html).toMatch(/href="\/app\/venue\/public\/Cafe01"[^>]*>[\s\S]*?Campus-Café Nord ansehen/);
  });

  test("an unknown venue shows the page that reveals nothing", () => {
    expect(text(feedback(null))).toContain("Diese Seite ist nicht verfügbar");
  });
});
