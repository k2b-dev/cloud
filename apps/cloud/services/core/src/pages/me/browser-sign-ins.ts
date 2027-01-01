import type { BrowserCode, OsCode } from "@k2b/cloud/server/request-context";
import type { BrowserSignIn } from "@k2b/cloud/services";
import { dates, i18n } from "@k2b/stdlib";
import { signInMethod } from "../../notifications";

/** One browser of the list, in words the server wrote, so the browser paints the same picture first. */
export type BrowserRow = {
  name: string;
  details: string;
  phone: boolean;
  current: boolean;
  isNew: boolean;
};

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      onSystem: ({ name, os }: { name: string; os: string }) => `${name} on ${os}`,
      someBrowser: "Browser",
      unknownBrowser: "Unknown browser",
      thisBrowser: "This browser",
      macOrIpad: "Mac or iPad",
      place: ({ place }: { place: string }) => `Approximately ${place}`,
      method: ({ method }: { method: string }) => `Sign-in method: ${method}`,
      once: ({ time }: { time: string }) => `Signed in on ${time}`,
      latest: ({ time }: { time: string }) => `Latest sign-in on ${time}`,
      first: ({ time }: { time: string }) => `First sign-in on ${time}`,
    },
    de: {
      onSystem: ({ name, os }) => `${name} auf ${os}`,
      someBrowser: "Browser",
      unknownBrowser: "Unbekannter Browser",
      thisBrowser: "Dieser Browser",
      macOrIpad: "Mac oder iPad",
      place: ({ place }) => `Ungefähr ${place}`,
      method: ({ method }) => `Anmeldeweg: ${method}`,
      once: ({ time }) => `Angemeldet am ${time}`,
      latest: ({ time }) => `Letzte Anmeldung am ${time}`,
      first: ({ time }) => `Erste Anmeldung am ${time}`,
    },
  },
});

const browserNames = {
  firefox: "Firefox",
  chrome: "Chrome",
  safari: "Safari",
  edge: "Edge",
  samsung: "Samsung Internet",
  opera: "Opera",
  other: null,
} satisfies Record<BrowserCode, string | null>;

/** Null for a code that names no country, such as the one of an unknown place. */
const countryName = (code: string | null, locale: string): string | null => {
  if (!code || code === "ZZ") return null;
  try {
    return new Intl.DisplayNames([locale], { type: "region", fallback: "none" }).of(code) ?? null;
  } catch {
    return null;
  }
};

/** What the account page shows: the remembered browsers, or only this one as its request describes it. */
export const browserRows = (
  signIns: readonly BrowserSignIn[],
  here: { browser: BrowserCode; os: OsCode },
  { locale, timeZone }: { locale: string; timeZone: string },
): { rows: BrowserRow[]; places: boolean } => {
  const { t } = messages.resolve([locale]);
  const row = (
    { browser, os }: { browser: BrowserCode; os: OsCode },
    facts: (string | null)[],
    { current, isNew }: { current: boolean; isNew: boolean },
  ): BrowserRow => {
    const system = {
      windows: "Windows",
      macos: "macOS",
      "mac-or-ipad": t.macOrIpad,
      ios: "iOS",
      android: "Android",
      linux: "Linux",
      chromeos: "ChromeOS",
      other: null,
    }[os];
    const name = browserNames[browser];
    const title = system ? t.onSystem({ name: name ?? t.someBrowser, os: system }) : (name ?? (current ? t.thisBrowser : t.unknownBrowser));
    return {
      name: title,
      details: [current && title !== t.thisBrowser ? t.thisBrowser : null, ...facts].filter((fact) => fact !== null).join(" · "),
      phone: os === "ios" || os === "android",
      current,
      isNew,
    };
  };
  const time = (at: Date) => dates.formatDateTime(at, { locale, timeZone });
  let places = false;
  const rows = signIns.map((signIn) => {
    const place = [signIn.city, countryName(signIn.country, locale)].filter((part) => part !== null).join(", ");
    places ||= place !== "";
    const once = signIn.firstSignInAt.getTime() === signIn.latestSignInAt.getTime();
    return row(
      signIn,
      [
        place ? t.place({ place }) : null,
        once ? t.once({ time: time(signIn.latestSignInAt) }) : t.latest({ time: time(signIn.latestSignInAt) }),
        signIn.method ? t.method({ method: signInMethod(signIn.method, null, locale) }) : null,
        once ? null : t.first({ time: time(signIn.firstSignInAt) }),
      ],
      signIn,
    );
  });
  // Without its cookie, or once its row is gone, this browser still stands here, once.
  if (!rows[0]?.current) rows.unshift(row(here, [], { current: true, isNew: false }));
  return { rows, places };
};
