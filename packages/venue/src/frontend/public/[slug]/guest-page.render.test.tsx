import { describe, expect, test } from "bun:test";
import { LocaleProvider } from "@k2b/ui";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import "../../ssr-test-plugin";
import type { PublicSection, PublicStatus } from "../../../contracts";
import { cafe, guestStates, saturdayAt, statusAt } from "./guest-page.browser-fixture";

const { GuestPage, GuestUnavailable, guestMeasure, venueIconName } = await import("./guest-page");
const { linkIcon, linkTarget } = await import("./guest-page.port");
const { formatPhone } = await import("../../../phone-format");
const { GuestFeedbackPage } = await import("./feedback/guest-feedback-page");

const render = (locale: string, content: () => JSX.Element) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return content();
      },
    }),
  );
const guest = (status: PublicStatus, locale = "de") =>
  render(locale, () => createComponent(GuestPage, { status, feedbackUrl: `/app/venue/public/${status.venue.id}/feedback` }));
const feedback = (status: PublicStatus | null) =>
  render("de", () => createComponent(GuestFeedbackPage, { status, backUrl: "/app/venue/public/Cafe01" }));

const text = (html: string) =>
  html
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ");

/** The hero's words: what stands in the main column before the first section. */
const hero = (status: PublicStatus, locale = "de") => {
  const words = text(guest(status, locale));
  const first = status.sections[0]?.title;
  return words.slice(words.indexOf(status.venue.name) + status.venue.name.length, first ? words.indexOf(first) : undefined).trim();
};

describe("Venue guest page: the hero says now in one statement", () => {
  test("open: until when, and what comes after a closed tomorrow", () => {
    expect(hero(guestStates.open())).toBe("Bewerten Geöffnet bis 15:00 Morgen geschlossen · Montag ab 08:00");
  });

  test("opens later today: when, today's window and the next day", () => {
    expect(hero(guestStates.later())).toBe("Bewerten Öffnet um 10:00 Heute 10:00–15:00 · Montag ab 08:00");
  });

  test("closed for the day: when it opens next, with its date", () => {
    expect(hero(guestStates.closed())).toBe("Bewerten Geschlossen Öffnet Montag, 30. Nov. um 08:00");
  });

  test("a closure today names the hours it replaces and its reason", () => {
    expect(hero(guestStates.exception())).toBe("Bewerten Heute geschlossen Statt 10:00–15:00 · Inventur Öffnet Montag, 30. Nov. um 08:00");
  });

  test("a special opening today, an end at midnight, and the next open day after a closed one", () => {
    expect(hero(guestStates.worst())).toStartWith(
      "Bewerten Geöffnet bis 23:00 Sonderöffnung 18:00–23:00 · Lange Nacht der Wissenschaften – mit Live-Musik im Innenhof und Führungen durch das Haus Morgen 10:00–13:00",
    );
    // the bar's Wednesday is a private party: the next opening is Thursday, and its night ends at 24:00
    expect(hero(guestStates.bar())).toBe("Bewerten Öffnet um 20:00 Heute 20:00–24:00 · Donnerstag ab 20:00");
    expect(hero(statusAt(cafe, saturdayAt("14:00"), { sections: [] }))).toStartWith("Bewerten Geöffnet bis 15:00");
  });

  test("a venue without hours says once that nothing is planned", () => {
    const none = statusAt({ ...cafe, rules: [], changes: [] }, saturdayAt("12:00"));
    const words = text(guest(none));
    expect(words.split("In den nächsten zwei Wochen ist keine Öffnung geplant.").length - 1).toBe(1);
    expect(words).not.toContain("Öffnungszeiten");
    expect(words).not.toContain("Geänderte Zeiten");
  });

  test("speaks English on an English request", () => {
    expect(hero(guestStates.open(), "en")).toBe("Rate Open until 15:00 Closed tomorrow · Monday from 08:00");
    expect(hero(guestStates.closed(), "en")).toBe("Rate Closed Opens Monday, Nov 30 at 08:00");
  });
});

describe("Venue guest page: content and facts", () => {
  test("reads the hero, the sections in the admin's order, then the week and the changed hours", () => {
    const status = guestStates.open();
    const words = text(guest(status));
    const places = ["Geöffnet", ...status.sections.map((section) => section.title), "Öffnungszeiten", "Geänderte Zeiten"].map((title) =>
      words.indexOf(title),
    );
    expect(places.every((place) => place >= 0)).toBe(true);
    expect(places).toEqual(places.toSorted((a, b) => a - b));
    for (const line of ["Linsen-Dal mit Basmatireis", "Rote Linsen, Kokosmilch, frischer Koriander", "vegan · Allergene: 9", "4,20 €"])
      expect(words).toContain(line);
    expect(words).toContain("Montag 08:00–18:00");
    expect(words).toContain("Sonntag Geschlossen");
  });

  test("the changed hours start tomorrow: today stands in the hero only", () => {
    const words = text(guest(guestStates.worst()));
    expect(words.split("Lange Nacht der Wissenschaften").length - 1).toBe(1);
    // the reason follows the state on its line
    expect(words).toContain("Mo., 30. Nov. Geschlossen · Grundreinigung");
    expect(words).toContain("Mi., 9. Dez. 08:00–10:00 · Frühstück für Erstsemester");
    // today's row shows the special opening instead of the regular Saturday
    expect(words).toContain("Samstag 18:00–23:00");
    expect(words).toContain("Montag Mittagstisch 11:30–14:00 17:00–22:00");
  });

  test("a day with a break draws both windows on its track, a closed day none", () => {
    const html = guest(guestStates.breaks());
    const bars = (html.match(/class="vg-range"[^>]*>([\s\S]*?)<\/span>/g) ?? []).map((bar) => bar.match(/<i /g)?.length ?? 0);
    // Monday to Thursday with a break, Friday and Saturday whole, Sunday closed
    expect(bars).toEqual([2, 2, 2, 2, 1, 1, 0]);
  });

  test("a closure today marks today's row in warn", () => {
    const html = guest(guestStates.exception());
    expect(html).toMatch(/aria-current="date"[\s\S]*?Samstag[\s\S]*?class="vg-v vg-warn"[^>]*>Geschlossen</);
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

  test("the venue's description stands under the hero", () => {
    const words = text(guest(guestStates.worst()));
    expect(words.indexOf("Café am Tag, Bar am Abend")).toBeGreaterThan(words.indexOf("Morgen 10:00–13:00"));
  });

  test("“Rate” leads to the feedback page and leaves while the venue takes no feedback", () => {
    expect(guest(guestStates.open())).toMatch(/<a[^>]*href="\/app\/venue\/public\/Cafe01\/feedback"[^>]*>[\s\S]*?Bewerten/);
    expect(text(guest(guestStates.nofeedback()))).not.toContain("Bewerten");
  });

  test("the guest page is no island: it reads without a script", () => {
    for (const state of ["open", "worst", "nosections"] as const) expect(guest(guestStates[state]())).not.toContain("solid-island");
    expect(render("de", () => createComponent(GuestUnavailable, {}))).not.toContain("solid-island");
  });

  test("an unknown venue shows the page that reveals nothing, with the way to Venues", () => {
    const words = text(render("de", () => createComponent(GuestUnavailable, {})));
    expect(words).toContain("Diese Seite ist nicht verfügbar");
    expect(words).toContain("Standorte öffnen");
  });
});

describe("Venue guest pages: the venue's measure, colour and mark", () => {
  /** The Workspace's opening tag: where the page's accent sits. */
  const workspace = (html: string) => html.match(/<div[^>]*data-k2-part="Workspace"[^>]*>/)?.[0] ?? "";

  test("a page with sections takes the wide card, one without them and the page that reveals nothing the narrow one", () => {
    expect(guestMeasure(guestStates.open())).toBe("page");
    expect(guestMeasure(guestStates.nosections())).toBe("task");
    expect(guestMeasure(null)).toBe("task");
  });

  test("both pages stand in the venue's colour, worked out on the server", () => {
    for (const html of [guest(guestStates.open()), feedback(guestStates.open())]) {
      const head = workspace(html);
      expect(head).toContain("data-k2-accent");
      expect(head).toContain("--k2-app:#c2410c");
      expect(head).toMatch(/--k2-primary-ink:#[0-9a-f]{6}/);
    }
  });

  test("a stored colour that is no hex colour leaves the app's colour", () => {
    for (const accentColor of ["", "orange", "#c2410c80", "#c2410c;color:red"]) {
      const status = statusAt({ ...cafe, venue: { ...cafe.venue, accentColor } }, saturdayAt("12:00"));
      for (const html of [guest(status), feedback(status)]) {
        expect(workspace(html)).not.toContain("data-k2-accent");
        expect(workspace(html)).not.toContain("--k2-app");
      }
    }
  });

  test("the state takes the venue's ink while open, and stays neutral while closed", () => {
    expect(guest(guestStates.open())).toMatch(/class="vg-figure"[^>]*>Geöffnet</);
    expect(guest(guestStates.closed())).toMatch(/class="vg-figure vg-neutral"[^>]*>Geschlossen</);
    expect(guest(guestStates.later())).toMatch(/class="vg-figure vg-neutral"[^>]*>Öffnet um 10:00</);
    // a special opening today is said in the venue's colour, a closure in warn, each after its dot
    expect(guest(guestStates.worst())).toMatch(
      /class="vg-why vg-app"[^>]*><span class="vg-dot vg-app"[^>]*><\/span>Sonderöffnung 18:00–23:00/,
    );
    expect(guest(guestStates.exception())).toMatch(/class="vg-why"[^>]*><span class="vg-dot vg-warn"[^>]*><\/span>Statt 10:00–15:00/);
  });

  test("the hero takes a tint of the venue's colour only where no banner stands above it", () => {
    const hero = (html: string) => html.match(/<div class="vg-hero[^"]*"/)?.[0] ?? "";
    expect(hero(guest(guestStates.open()))).toBe('<div class="vg-hero"');
    expect(hero(guest(guestStates.nobrand()))).toBe('<div class="vg-hero vg-tinted"');
    expect(hero(guest(guestStates.bar()))).toBe('<div class="vg-hero vg-tinted"');
  });

  test("the head leads with the venue's square mark: its logo, or its icon on its colour", () => {
    const lead = (html: string) => html.slice(html.indexOf('data-k2-part="Bar"'), html.indexOf('data-k2-part="RecordHead"'));
    const logo = lead(guest(guestStates.open()));
    expect(logo).toContain('data-k2-part="Mark"');
    expect(logo).not.toContain('data-k2-part="Avatar"');
    expect(logo).toContain("ti-cup");
    // the name may take a second line on the phone (RecordHead wrap)
    expect(guest(guestStates.open())).toMatch(/<h1[^>]*data-k2-part="RecordHead"[^>]*data-wrap=""/);
    expect(logo).toContain("<img");
    const sign = lead(guest(guestStates.bar()));
    expect(sign).toContain('data-k2-part="Mark"');
    expect(sign).toContain('data-name="glass-full"');
    expect(sign).not.toContain("<img");
    expect(lead(feedback(guestStates.open()))).toContain('data-k2-part="Mark"');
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
  const lines = (row: string) => ["vg-t1", "vg-t2", "vg-t3"].filter((line) => row.includes(`class="${line}"`));

  test("a dish: its name, its description, then its info on the quiet third line; menus and links in the reading measure", () => {
    const html = guest(guestStates.open());
    expect(lines(rowOf(html, "Linsen-Dal mit Basmatireis"))).toEqual(["vg-t1", "vg-t2", "vg-t3"]);
    // a dish with only a price keeps one line, its price at the end
    expect(lines(rowOf(html, "Espresso"))).toEqual(["vg-t1"]);
    expect(rowOf(html, "Espresso")).toContain('<div class="vg-end">1,60 €</div>');
    expect(lines(rowOf(html, "Cappuccino"))).toEqual(["vg-t1", "vg-t2"]);
    for (const title of ["Heute auf der Karte", "Kaffee und Getränke", "Kontakt und Wege"])
      expect(html).toMatch(new RegExp(`<section class="vg-sec" aria-label="${title}"[^>]*><div class="vg-measure">`));
    // the count stands in the head, on the title's line
    expect(html).toMatch(/<h2>Heute auf der Karte <em>4<\/em><\/h2>/);
  });

  test("each link leads with its sign on a quiet square and ends with a chevron", () => {
    const html = guest(guestStates.open());
    const links = html.slice(html.indexOf(">Kontakt und Wege<"));
    expect(links.match(/class="vg-mark vg-n"/g)?.length).toBe(4);
    expect(links.match(/ti-chevron-right/g)?.length).toBe(4);
    for (const sign of ["map-pin", "phone", "mail", "world"]) expect(links).toContain(`ti ti-${sign}`);
    expect(links.match(/<a class="vg-r vg-link" href=/g)?.length).toBe(4);
  });

  test("the week has no head row and an axis under its bars; the changed hours say their window in their head", () => {
    const html = guest(guestStates.open());
    const week = html.slice(html.indexOf('aria-label="Öffnungszeiten"'), html.indexOf('aria-label="Geänderte Zeiten"'));
    expect(week).not.toContain("<th");
    expect(week).not.toContain('role="columnheader"');
    expect(text(week.slice(week.indexOf('class="vg-axis"')))).toContain("6 12 18 24");
    expect(html).toMatch(/<h2>Geänderte Zeiten <em>3<\/em><\/h2><span class="vg-note">nächste 30 Tage<\/span>/);
    // a special opening carries the neutral grey dot, a closure the warn dot
    expect(html).toMatch(/<span class="vg-dot"[^>]*><\/span><span class="vg-why-text"><b>18:00–23:00<\/b>/);
    expect(html).toMatch(/<span class="vg-dot vg-warn"[^>]*><\/span><span class="vg-why-text"><b>Geschlossen<\/b>/);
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
    const html = render("de", () => createComponent(GuestPage, { status, feedbackUrl: "/x", phone: formatPhone }));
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
    expect(html).toContain("<h2>Feedback ist gerade geschlossen</h2>");
    expect(html).toMatch(/href="\/app\/venue\/public\/Cafe01"[^>]*>[\s\S]*?Campus-Café Nord ansehen/);
  });

  test("an unknown venue shows the page that reveals nothing", () => {
    expect(text(feedback(null))).toContain("Diese Seite ist nicht verfügbar");
  });
});
