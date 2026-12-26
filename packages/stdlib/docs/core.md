# Core Modules

```ts
import { encoding, crypto, password, dates, fileIcons, gradients, result, svg, timing, streaming, text, fuzzy, highlight, searchParams, cache } from "@k2b/stdlib";
import { qr } from "@k2b/stdlib/qr"; // separate subpath -- requires the optional `lean-qr` peer
```

## money

Exact signed minor units with currency, strict localized parsing, decimal factors,
explicit rounding, tax breakdowns and lossless weighted allocation. Imports from
the root and runs in Bun, browsers and workers.

See [Exact money amounts](./money.md) for the API and invoice examples.

## encoding

Base64, hex, and Base32 encode/decode. Uses native `Buffer`/`Uint8Array.toHex` when available.

```ts
import { encoding } from "@k2b/stdlib";

const bytes = new Uint8Array([0xca, 0xfe]);
encoding.toHex(bytes);    // "cafe"
encoding.toBase64(bytes);  // "yv4="
encoding.toBase32(bytes);  // "ZL7A===="

// Round-trip
encoding.fromHex("cafe");
encoding.fromBase64("yv4=");
encoding.fromBase32("ZL7A====");

// Base62 (URL-safe, no special chars)
encoding.toBase62(123456789);        // "8M0kX"
encoding.toBase62(42, 6);            // "000010" (min 6 chars)
encoding.fromBase62("8M0kX");        // 123456789
```

## crypto

SHA-256 hashing, UUID/ULID generation, key generation, symmetric/asymmetric encryption, TOTP, and digital signatures. All built on the Web Crypto API.

### Common utilities

```ts
import { crypto } from "@k2b/stdlib";

await crypto.common.hash("hello");          // SHA-256 hex string
crypto.common.fnv1aHash("hello");           // fast non-crypto hash
crypto.common.uuid();                       // crypto.randomUUID()
crypto.common.ulid();                       // sortable 26-char ULID
crypto.common.ulid({ timestamp: Date.now() });
crypto.common.ulid({ monotonic: true });     // ordered within the same millisecond
crypto.common.readableId();                 // "a3X-B7nm-4Kp-qR9v"
crypto.common.readableId(5, 5);             // "3nK4p-Xm9Bq"
crypto.common.generateKey();                // 256-bit hex key
```

ULIDs are sortable identifiers, not secrets: the timestamp is visible in the first 10 characters. Use `generateKey()` for tokens or credentials.

### Symmetric encryption (AES-256-GCM)

```ts
// Password-based (PBKDF2, 100k iterations)
const enc = await crypto.symmetric.encrypt({ payload: "secret", key: "password" });
const dec = await crypto.symmetric.decrypt({ payload: enc, key: "password" });

// High-entropy key (HKDF, fast)
const key = crypto.common.generateKey();
const enc2 = await crypto.symmetric.encrypt({ payload: "data", key, stretched: false });
```

### Asymmetric encryption (ECDH P-256 + AES-256-GCM)

```ts
const { privateKey, publicKey } = await crypto.asymmetric.generate();
const encrypted = await crypto.asymmetric.encrypt({ payload: "hello", publicKey });
const decrypted = await crypto.asymmetric.decrypt({ payload: encrypted, privateKey });
```

### Digital signatures (ECDSA P-256)

```ts
const { nonce, timestamp, signature } = await crypto.asymmetric.sign({
  privateKey,
  message: "important data",
});
const valid = await crypto.asymmetric.verify({
  publicKey,
  signature,
  nonce,
  timestamp,
  message: "important data",
});
```

### TOTP (RFC 6238)

```ts
const { uri, secret } = await crypto.totp.create({ label: "user@example.com", issuer: "MyApp" });
// Show `uri` as QR code, store `secret` encrypted
const ok = await crypto.totp.verify({ token: "123456", secret });
```

## password

Password generation and strength analysis. Separated from crypto for tree-shaking -- importing crypto won't pull in the 5KB wordlist.

```ts
import { password } from "@k2b/stdlib";

password.random();                                    // "aB3kLm9xQr2Wp5Nj7Ht" (20 chars)
password.random({ length: 32, symbols: true });
password.memorable();                                 // "correct-horse-battery-staple"
password.memorable({ capitalize: true, addNumber: true });
password.pin();                                       // "384729"
password.pin({ length: 4 });                          // "2847"

// Strength analysis
password.strength("correct-horse-battery-staple");
// { entropy: 41.36, score: 2, label: "fair", crackTime: "5 minutes", feedback: ["Use more random words"] }

password.strength("password123");
// { entropy: 12.7, score: 1, label: "weak", crackTime: "seconds", feedback: ["Add more characters", ...] }
```

The memorable generator uses the EFF Short Wordlist 1 (1,296 words, 10.34 bits/word). Four random words are easy to type; use six or more words when offline cracking resistance matters.

## dates

Date formatting, relative time, and calendar helpers with optional IANA timezone support.

Most functions accept a final context object:

```ts
type DateContext = {
  timeZone?: string;      // e.g. "Europe/Berlin", "America/New_York"
  locale?: string;        // e.g. "en", "de", "fr"
  weekStartsOn?: 0 | 1;   // Sunday or Monday, default Monday
  firstDayOfWeek?: 0 | 1; // Alias for weekStartsOn
};
```

Absolute formatters default to UTC; calendar helpers default to the runtime's local timezone. Pass `timeZone` when the user's calendar day matters.

Since 0.27.0, `formatDate` follows the locale's order and punctuation through
`Intl.DateTimeFormat`. The default locale is `en`, so English output changes from
`05 Mar 2025` to `Mar 5, 2025`. Use `en-GB` for day-first English.
`formatDateTime` uses the same date and retains its 24-hour clock. Relative
formatters use this spelling in their absolute fallback, as does recurrence
`until`; their bucket logic is unchanged. `formatDateKey` and `formatDateShort`
keep their existing behavior (`formatDateShort` is still fixed `d.M.`).

```ts
dates.formatDate("2026-05-02", { locale: "de" }); // "2. Mai 2026"
dates.formatDate("2026-05-02", { locale: "de", style: "numeric" }); // "02.05.2026"
dates.formatDate("2026-05-02", { locale: "en-GB", style: "numeric" }); // "02/05/2026"
dates.formatDate("2026-05-02", { style: "numeric" }); // "05/02/2026"
```

```ts
import { dates } from "@k2b/stdlib";

dates.formatDate("2025-03-05T13:53:00Z");         // "Mar 5, 2025"
dates.formatDateTime("2025-03-05T13:53:00Z");      // "Mar 5, 2025, 13:53"
dates.formatDateTime("2025-03-05T23:30:00Z", { timeZone: "Europe/Berlin" });
// "Mar 6, 2025, 00:30"
dates.formatDateTimeRelative(new Date());           // "now"
dates.formatDateRelative(new Date());               // "14:30"
dates.formatTimeSpan("2025-03-10T00:00:00Z");       // "in 3 days"
dates.formatDuration("2025-03-01", "2025-03-03");   // "2 days"

// Relative wording and duration units come from Intl and follow the context
// locale (default "en"); pass `base` for deterministic output.
dates.formatDateTimeRelative(t, { locale: "de" });  // "vor 30 Minuten"
// The short form leads a quiet line: today in short words, then by calendar day in the zone.
dates.formatDateTimeRelative(t, { base, style: "short", timeZone: "Europe/Berlin" }); // "8 min. ago"
dates.formatDateTimeRelative(y, { base, style: "short", locale: "de", timeZone: "Europe/Berlin" }); // "Gestern, 16:20"
dates.formatTimeSpan(t, { base, locale: "de" });    // "vor 3 Stunden"
dates.formatDuration(a, b, { locale: "de" });       // "2 Stunden, 30 Minuten"

// Cloud edit flow: store UTC, render/edit in the app timezone
const input = dates.instantToZonedInput(event.startsAt, app.timeZone);
const startsAt = dates.zonedDateTimeToInstant(input, app.timeZone);

// Recurrence: preserve local wall-clock time across DST
const nextStartsAt = dates.addZonedInstant(event.startsAt, {
  timeZone: event.timeZone,
  weeks: 1,
});

// Recurrence rules as human-readable text
dates.formatRecurrence({ freq: "weekly", byWeekday: [2, 3], until: new Date("2024-12-23") });
// "Every Tue and Wed until Dec 23, 2024"
dates.formatRecurrence({ freq: "monthly", interval: 2, count: 6 });
// "Every 2 months, 6 times"
```

`formatRecurrence` uses an English sentence skeleton; weekday names, unit
names, and dates follow the context locale. For fully localized sentences,
compose `formatRecurrenceParts` (all parts come from `Intl`) with your own
message catalog:

```ts
dates.formatRecurrenceParts(
  { freq: "weekly", byWeekday: [2, 3], until: new Date("2024-12-23") },
  { locale: "de" },
);
// { every: "Woche", weekdays: "Di und Mi", until: "23 Dez. 2024" }
// -> t.recurrence(parts) => `Jeden ${parts.weekdays} bis ${parts.until}`
```

Timezone conversion uses the runtime's IANA data, including non-hour and
historical sub-minute offsets. `zonedDateTimeToInstant` rejects ambiguous and
nonexistent wall-clock times by default; pass `disambiguation` only when
choosing or shifting an occurrence is intentional.

## dates (calendar views)

Calendar grids, date checks, navigation, and locale-aware formatting are all part of the `dates` module.

```ts
import { dates } from "@k2b/stdlib";

const weeks = dates.getMonthGrid(2025, 0);  // January 2025, 2D array of Dates
const days = dates.getWeekDays(new Date());  // Mon-Sun array
const range = dates.getDateRange("month", new Date());
const berlinRange = dates.getDateRange("week", new Date(), { timeZone: "Europe/Berlin" });

dates.isToday(new Date());                  // true
dates.isSameDay(a, b, { timeZone: "America/New_York" });
dates.addMonths(new Date(), -1, { timeZone: "Europe/Berlin" });
dates.formatMonthYear(new Date());                      // "March 2025"
dates.formatMonthYear(new Date(), { locale: "de" });    // "März 2025"
dates.formatDateKey(new Date(), { timeZone: "Asia/Tokyo" }); // "2025-03-05"
dates.weekdays({ locale: "fr" });                       // ["lun.", "mar.", ...]

// Filter items that fall on a date
const items = dates.getDayItems(allItems, date, { timeZone: "Europe/Berlin" });

// Build calendar URLs
dates.buildCalendarUrl("/app", { view: "week", date: new Date() }, { timeZone: "Europe/Berlin" });
```

## dates (public holidays)

Statutory German public holidays by federal state, returned as calendar dates
and stable keys. Names belong to the app's message catalog; the module never
returns names and has no locale or timezone setting.

```ts
import { dates, publicHolidays } from "@k2b/stdlib";
import type { GermanState, HolidayKey } from "@k2b/stdlib";

// Both exports have this signature:
// publicHolidays(year: number, region: HolidayRegion): Holiday[]
type HolidayRegion = "DE" | `DE-${GermanState}`;
type Holiday = {
  date: string;        // "YYYY-MM-DD"
  key: HolidayKey;     // See the table below
  nationwide: boolean; // Applies in all 16 states that year
};

dates.publicHolidays(2026, "DE-BY");
publicHolidays(2026, "DE"); // Only nationwide holidays
```

`GermanState`, `HolidayRegion`, `HolidayKey`, and `Holiday` are also root exports.

State region codes use the `DE-` prefix: `BW` Baden-Württemberg, `BY` Bavaria,
`BE` Berlin, `BB` Brandenburg, `HB` Bremen, `HH` Hamburg, `HE` Hesse,
`MV` Mecklenburg-Western Pomerania, `NI` Lower Saxony, `NW` North Rhine-Westphalia,
`RP` Rhineland-Palatinate, `SL` Saarland, `SN` Saxony, `ST` Saxony-Anhalt,
`SH` Schleswig-Holstein, and `TH` Thuringia. `DE` returns only holidays that
apply in every state that year, including Reformation Day in 2017.

In the table, **E** means Easter Sunday and offsets are calendar days.
“All” means all 16 states; “Every year” means every supported year.

| Key | Date rule | States | Since / only |
|---|---|---|---|
| `new-year` | 01-01 | All | Every year |
| `epiphany` | 01-06 | BW BY ST | Every year |
| `womens-day` | 03-08 | BE; MV | BE since 2019; MV since 2023 |
| `good-friday` | E − 2 | All | Every year |
| `easter-sunday` | E | BB | Every year |
| `easter-monday` | E + 1 | All | Every year |
| `labour-day` | 05-01 | All | Every year |
| `liberation-day` | 05-08 | BE | Only 2020 and 2025 |
| `ascension-day` | E + 39 | All | Every year |
| `whit-sunday` | E + 49 | BB | Every year |
| `whit-monday` | E + 50 | All | Every year |
| `corpus-christi` | E + 60 | BW BY HE NW RP SL | Every year |
| `uprising-1953` | 06-17 | BE | Only 2028 |
| `assumption-day` | 08-15 | SL | Every year |
| `childrens-day` | 09-20 | TH | Since 2019 |
| `german-unity-day` | 10-03 | All | Every year |
| `reformation-day` | 10-31 | BB MV SN ST TH; HB HH NI SH; All | First group every year; second since 2018; all only in 2017 |
| `all-saints-day` | 11-01 | BW BY NW RP SL | Every year |
| `repentance-day` | Last Wednesday strictly before 11-23 (11-16–11-22) | SN | Every year |
| `christmas-day` | 12-25 | All | Every year |
| `boxing-day` | 12-26 | All | Every year |

Years must be integers from **1995 through 9999**, inclusive. The lower bound
starts when Repentance and Prayer Day ceased to be a holiday outside Saxony;
the upper bound keeps dates within four-digit years. Invalid years (including
`NaN`, `Infinity`, and fractions) and unknown region codes throw `RangeError`
naming the invalid value. Region codes are case-sensitive; `BY` needs the
`DE-` prefix.

Results are sorted by date. Holidays sharing a date are kept in table order:
on 2008-05-01, `labour-day` comes before `ascension-day`. Each call returns a
fresh array of fresh objects, so callers may mutate the result.

Not modelled: Assumption Day in Bavarian municipalities with a predominantly
Catholic population, Corpus Christi in some municipalities of Saxony and
Thuringia, Augsburg Peace Festival (08-08, city of Augsburg only), and days
without a statutory day off such as Christmas Eve and New Year's Eve.
Easter Sunday and Whit Sunday are included only for Brandenburg, whose holiday
law lists them explicitly; Hesse treats Sundays under its general Sunday rule.

Translate the keys through an app-owned `i18n.define` catalog:

```ts
import { dates, i18n } from "@k2b/stdlib";
import type { HolidayKey } from "@k2b/stdlib";

const catalog = i18n.define({
  baseLocale: "de",
  messages: { de: {
    "new-year": "Neujahr", "epiphany": "Heilige Drei Könige",
    "womens-day": "Internationaler Frauentag", "good-friday": "Karfreitag",
    "easter-sunday": "Ostersonntag", "easter-monday": "Ostermontag",
    "labour-day": "Tag der Arbeit", "liberation-day": "Tag der Befreiung",
    "ascension-day": "Christi Himmelfahrt", "whit-sunday": "Pfingstsonntag",
    "whit-monday": "Pfingstmontag", "corpus-christi": "Fronleichnam",
    "uprising-1953": "Jahrestag des Volksaufstands vom 17. Juni 1953",
    "assumption-day": "Mariä Himmelfahrt", "childrens-day": "Weltkindertag",
    "german-unity-day": "Tag der Deutschen Einheit", "reformation-day": "Reformationstag",
    "all-saints-day": "Allerheiligen", "repentance-day": "Buß- und Bettag",
    "christmas-day": "Erster Weihnachtstag", "boxing-day": "Zweiter Weihnachtstag",
  } satisfies Record<HolidayKey, string> },
});
const { t } = catalog.resolve(["de"]);
const labelled = dates.publicHolidays(2026, "DE-BY").map((holiday) => ({
  ...holiday, name: t[holiday.key],
}));
```

## fileIcons

Maps files to Tabler icon CSS classes and broad categories by extension and MIME type.

```ts
import { fileIcons } from "@k2b/stdlib";

fileIcons.getFileIcon({ name: "app.ts", type: "file" });
// "ti-brand-typescript text-blue-500"

fileIcons.getFileIcon({ name: "photos", type: "directory" });
// "ti-photo text-emerald-500"

fileIcons.getFileCategory({ name: "photo.jpg", type: "file" });
// "image"
```

## gradients

Named CSS gradient presets for UI theming (Berry, Ocean, Sunset, Forest, Pride, Gold, Mono).

```ts
import { gradients } from "@k2b/stdlib";

gradients.presets;                    // GradientPreset[]
gradients.getById("ocean");          // { id, label, style, preview }
gradients.defaultGradient;           // Berry preset
```

Apply with inline styles: `<span style={preset.style}>Username</span>`.

## i18n

Type-safe message catalogs with BCP-47 locale resolution, plus thin `Intl`
wrappers. Dependency-free and SSR-safe: no global state, no cookies, no
framework glue -- `resolve` returns a request-local translator.

```ts
import { i18n } from "@k2b/stdlib";

const catalog = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "Inbox",
      greeting: ({ name }: { name: string }) => `Hello ${name}`,
    },
    de: {
      title: "Eingang",
      greeting: ({ name }) => `Hallo ${name}`, // params typed from the base locale
    },
  },
});

// Fallback: "de-AT" -> "de" -> baseLocale "en"
const { locale, t } = catalog.resolve(["de-AT", "en"]);  // locale === "de"
t.greeting({ name: "Ada" });                             // "Hallo Ada"
t.title;                                                 // "Eingang"

// Server request flow
const requested = i18n.parseAcceptLanguage(req.headers.get("accept-language"));
const { locale: l, t: tt } = catalog.resolve(requested);
```

The base locale defines the key set and parameter types; other locales are
checked against it at compile time and may omit keys. Missing keys fall back
through the locale's defined BCP-47 ancestors to the base locale
(`de-CH` -> `de` -> `en`, most specific wins). `catalog.check()` reports keys
that fall all the way through to the base locale plus extra keys per locale --
assert it returns `[]` in a unit test.

The resolved `locale` plugs straight into `dates` and `text`:

```ts
dates.formatDate(date, { locale });
text.pprintNumber(1_234_567, { locale });
```

Intl helpers for use inside (and outside) message functions:

```ts
i18n.plural(2, "de", { one: "Tag", other: "Tage" });  // "Tage" (Intl.PluralRules)
i18n.formatList(["Di", "Mi", "Fr"], "de");            // "Di, Mi und Fr" (Intl.ListFormat)
i18n.formatList(["a", "b"], "en", { type: "disjunction" }); // "a or b"
["Öl", "Apfel"].sort(i18n.compare("de"));             // ["Apfel", "Öl"] (Intl.Collator)
```

The stdlib itself ships no translations: all locale-dependent output
(weekday/month/unit names, relative time, numbers, lists, plural rules) comes
from the runtime's `Intl` CLDR data, which is complete in modern browsers,
Node, Bun, and edge runtimes. Only your own app messages live in catalogs.

## result

Typed `Result<T, E>` for service-layer error handling with pagination support.

```ts
import { ok, fail, err, unwrap, tryCatch, paginate, okMany } from "@k2b/stdlib";

// Constructors
ok({ id: 1 });                       // { ok: true, data: { id: 1 } }
fail(err.notFound("User"));          // { ok: false, error: { code: "NOT_FOUND", ... } }

// Error factories
err.badInput("Email required");      // 400
err.unauthenticated();               // 401
err.forbidden();                     // 403
err.notFound("User");                // 404
err.conflict("Email already exists"); // 409, the sentence as given
err.tooManyRequests();               // 429, TOO_MANY_REQUESTS
err.internal();                      // 500
err.unavailable();                   // 503, UNAVAILABLE

// Unwrap or throw
const data = unwrap(result);

// Wrap async functions
const result = await tryCatch(() => fetchUser(id));

// Pagination
const { page, perPage, offset } = paginate({ page: 2, perPage: 10 });
okMany(items, { page, perPage, total: 100 });
```

Since 0.35.0, `ServiceError.status` supports
`400 | 401 | 403 | 404 | 405 | 406 | 408 | 409 | 410 | 412 | 413 | 415 | 416 | 421 | 422 | 429 | 500 | 501 | 502 | 503 | 504`.
`err.unavailable(why?)` defaults to "Service unavailable";
`err.tooManyRequests(why?)` defaults to "Too many requests".
Custom codes use the same statuses, for example:

```ts
fail({ code: "READ_UNAVAILABLE", message: "Draft reads unavailable", status: 503 });
```

`isServiceError()` keeps its existing shape check: string `code` and `message`
fields and a numeric `status`. It accepts custom codes and numeric statuses
outside the static union; it does not validate HTTP status ranges.
`tryCatch()` preserves these structured errors without invoking `onError`.
Other thrown values use `onError`, or an internal 500 error when no mapper is
supplied.

Every `err` factory also accepts a catalog key with optional parameters and a
fallback message. Use this form when your application translates errors before
displaying or sending them.

```ts
fail(err.notFound({ key: "common.itemMissing" }));
fail(err.badInput({ key: "common.labelLength", params: { max: 100 } }));
```

The factory sets `message` to `message ?? key`. Only a string argument to
`notFound` gets the suffix `" not found"`. Parameters can hold any values,
including arrays, booleans and `null`. The factory preserves literal types so
checking `error.key` narrows the parameter types. If you omit `params`, the error
has no `params` property. `unwrap()` copies the key and any parameters onto the
thrown `Error`.

To check keys and parameters at compile time, register your application's
message types once in a TypeScript module.

```ts
import { err } from "@k2b/stdlib";

type AppMessageArgs = {
  "common.itemMissing": undefined;
  "common.labelLength": { max: number };
};

declare module "@k2b/stdlib" {
  interface ErrorCatalog extends AppMessageArgs {}
}

err.badInput({ key: "common.labelLength", params: { max: 100 } });
```

With a registered catalog, every object call must use a known key. Omit
`params` for `undefined` or `void` entries. Other entries require the declared
parameters. String calls work as before.

Keep `error.message` for diagnostics. For display, look up `error.key` in the
application catalog and supply `error.params`. For errors without a key, you can
map `error.code` to a localized message.

```ts
const errors = i18n.define({
  baseLocale: "en",
  messages: {
    en: { NOT_FOUND: "Not found", CONFLICT: "This conflicts with the current state" },
    de: { NOT_FOUND: "Nicht gefunden", CONFLICT: "Das widerspricht dem aktuellen Stand" },
  },
});
if (!result.ok) toast(errors.resolve(requested).t[result.error.code]);
```

## qr

QR code payload generators and SVG rendering. Lives behind the `/qr` subpath
so the optional `lean-qr` peer dependency is only required for consumers that
actually use QR features.

```ts
import { qr } from "@k2b/stdlib/qr";

// Generate payloads
qr.wifi({ ssid: "Office", password: "secret" });
qr.email({ to: "a@b.c", subject: "Hello" });
qr.tel({ number: "+49123456" });
qr.vcard({ firstName: "Jane", lastName: "Doe", email: "jane@example.com" });
qr.event({ title: "Meeting", start: "2025-06-15T14:30", end: "2025-06-15T15:30" });

// Render to SVG
const svgString = qr.toSvg(qr.wifi({ ssid: "Guest" }), {
  correctionLevel: "M",
  on: "#000",
  off: "#fff",
});
```

## svg

Deterministic SVG avatar generation and WebP data URL parsing.

```ts
import { svg } from "@k2b/stdlib";

const avatarBytes = svg.generateAvatar("user-123", "JD");
// Uint8Array containing a 128x128 SVG with color derived from the ID

const imageData = svg.parseWebpDataUrl("data:image/webp;base64,...");
// Uint8Array | null
```

## timing

Async timing utilities: sleep, jitter, write-coalescing, min-load-time, shuffle, random.

```ts
import { timing } from "@k2b/stdlib";

await timing.sleep(500);
timing.jitter(1000, 200);              // 800-1200 (crypto-random)
timing.random(1, 10, 1);               // integer 1-10
timing.shuffle([1, 2, 3, 4, 5]);       // Fisher-Yates shuffle

// Prevent UI flicker on fast requests
const data = await timing.withMinLoadTime(() => fetch("/api"), 300);

// Batch writes per key
const save = timing.buffer(
  async (key, data) => await api.save(key, data),
  2000,
);
save("doc-1", { title: "Draft" });
save("doc-1", { title: "Final" });   // replaces previous, flushes after 2s

// Debounce -- delays execution until input stops
const search = timing.debounce((query: string) => {
  fetchResults(query);
}, 300);
search("hel"); search("hello");     // only "hello" fires, after 300ms

// Throttle -- executes at most once per interval
const onScroll = timing.throttle(() => {
  updateScrollPosition();
}, 100);
```

## streaming

Async generators for consuming `ReadableStream` data. Works with `fetch()` response bodies.

```ts
import { streaming } from "@k2b/stdlib";

// Parse Server-Sent Events (SSE)
const res = await fetch("/api/events");
for await (const event of streaming.parseSSE(res.body!)) {
  console.log(event.event, event.data);
}

// Parse newline-delimited JSON (NDJSON)
const res2 = await fetch("/api/logs");
for await (const entry of streaming.parseNDJSON<LogEntry>(res2.body!)) {
  console.log(entry.level, entry.message);
}
```

## text

String transformation and formatting utilities.

```ts
import { text } from "@k2b/stdlib";

text.slugify("Hello World!");     // "hello-world"
text.humanize("hello_world-foo"); // "Hello world foo"
text.titleify("hello_world-foo"); // "Hello World Foo"
text.pprintNumber(1_234_567, { locale: "en-US" });                 // "1,234,567"
text.pprintNumber(1_234_567, { compact: true, locale: "en-US" });  // "1.2M"
text.pprintPercent(0.1234, { decimals: 1, locale: "en-US" });      // "12.3%"
text.pprintDurationMs(1_234, { locale: "en-US" });                 // "1.23s"
text.pprintDurationMs(90_000);                                     // "1m 30s"
text.pprintBytes(1536);                        // "1.5 KiB" (IEC default, 1024-base)
text.pprintBytes(1500, { mode: "si" });        // "1.5 KB"  (SI mode, 1000-base)
text.pprintBytes(1536, { locale: "de" });      // "1,5 KiB"
text.pprintBytes(0);                           // "0 B"
text.pprintBytesParts(1536);                   // { value: "1.5", unit: "KiB" } — for styled UI rendering
text.pprintBytesParts(1500, { mode: "si" });   // { value: "1.5", unit: "KB"  }
text.pprintCurrency(1234.5, "EUR", { locale: "de" });     // "1.234,50 €"
text.pprintCurrency(1234.5, "USD", { locale: "en-US" });  // "$1,234.50"

// Truncation and summarization
text.truncate("Hello World", 8);               // "Hello..."
text.truncate("Hello World", 8, "start");      // "...World"
text.summarize("Long paragraph...", 100);       // first 100 chars, word-boundary aware

// Case conversion
text.camelCase("hello-world");    // "helloWorld"
text.snakeCase("helloWorld");     // "hello_world"
text.kebabCase("HelloWorld");     // "hello-world"
text.pascalCase("hello_world");   // "HelloWorld"
```

All `pprint*` helpers accept an optional `locale` and default to the runtime
locale. Their suffixes remain deterministic across locales: compact numbers use
`k/M/B/T`, percentages use `%`, durations use `ms/s/m/h/d`, and byte units use
`B/KiB/MiB/...`. Only the numeric part is localized; `pprintCurrency` fully
follows the locale's currency conventions.

`pprintPercent` always accepts a ratio (`0.12` becomes `12%`); set `clamp: true`
to constrain the ratio to `0..1`. Explicit `decimals` are fixed, which supports
SLO-style output such as `99.900%`. Null, undefined, and non-finite values
return `"—"` unless `fallback` is supplied. Negative millisecond durations are
also invalid. Durations of at least one minute render at most two non-zero
units.

## fuzzy

Subsequence fuzzy match for UI search, Levenshtein distance for "did you
mean?" lookups and a word search over named things. Case-insensitive by default; pass `caseSensitive: true` to
opt into strict matching.

```ts
import { fuzzy, fuzzySearch } from "@k2b/stdlib";

// ─── Subsequence fuzzy match (UI search, command palette) ───────────────

fuzzy.match("udh", "userDashboard");
// { score: 78, ranges: [[0,1], [4,5], [7,8]] }

fuzzy.match("xyz", "userDashboard");                        // null
fuzzy.match("UDH", "userDashboard", { caseSensitive: true }); // null

// Filter + rank a list, with optional accessor and limit
fuzzy.filter("udh", ["userDashboard", "logout", "userHome"]);
// [{ item, target, score, ranges }, ...] sorted by score desc

fuzzy.filter("ab", users, { key: u => u.name, limit: 10 });

// Pre-split target into matched/non-matched runs for JSX <mark> highlighting
fuzzy.segments("userDashboard", [[0,1], [4,5], [7,8]]);
// [{ text: "u", match: true }, { text: "ser", match: false },
//  { text: "D", match: true }, { text: "as",  match: false },
//  { text: "h", match: true }, { text: "board", match: false }]

// ─── Levenshtein (typo-tolerant lookups) ────────────────────────────────

fuzzy.distance("color", "colour");                          // 1
fuzzy.distance("kitten", "sitting");                        // 3

fuzzy.closest("hellp", ["hello", "help", "world"]);
// { value: "hello", distance: 1, similarity: 0.8 }

fuzzy.closest("zzz", ["alpha", "beta"], { maxDistance: 2 }); // null

// ─── Word search over a name and a text (a catalog) ─────────────────────

const tools = [
  { name: "Photo", about: "Crop and compass" },
  { name: "Password", about: "Random or memorable" },
];
const by = { name: (tool) => tool.name, text: (tool) => tool.about };
fuzzySearch("pass", tools, by);    // Password (in the name), then Photo
fuzzySearch("pasword", tools, by); // Password
fuzzySearch("asas", tools, by);    // []
```

`fuzzy.match` and `fuzzy.filter` find letters in their order, also when they are scattered
over a long text. Use them for short names and abbreviations. `fuzzySearch` compares
whole words: every typed word has to stand in the name or the text, and items
with the words in their name come first. Only when nothing fits, it allows small
typing mistakes: none up to 3 letters, one from 4 on and two from 8 on. The shorter
of the typed and the found word counts, so "hand" does not find "and". Two
swapped letters are one mistake. A whole name that is mistyped like this always counts.

The `match` algorithm uses a fzf-inspired scoring heuristic that rewards
prefix matches, word boundaries (kebab/snake/space/dot/camelCase), contiguous
runs, and case agreement. Score values are raw and only comparable within a
single query — use them for sorting, not for cross-query thresholds.

## highlight

Headless string-to-HTML highlighting for textarea overlays, markdown previews,
and small domain-specific languages. It emits escaped HTML with semantic class
names only; it does not include CSS, themes, colors, DOM code, or external
parser dependencies.

```ts
import { highlight } from "@k2b/stdlib";

highlight.escape(`<b>"x"</b>`); // "&lt;b&gt;&quot;x&quot;&lt;/b&gt;"

highlight.markdown("**Ship** `v1`", {
  knownLabels: new Set(["#roadmap", "@team"]),
});
// Cloud-compatible markdown classes such as md-bold, md-code, md-syntax.

highlight.overlay("**Ship**", highlight.markdown, {
  ghost: { at: 8, text: " it" },
});
// Injects completion-ghost/data-completion-anchor after markdown rendering.

const renderFormula = highlight.compile([
  { kind: "comment", match: /#.*/ },
  { kind: "string", match: /"(?:\\.|[^"])*"/ },
  { kind: "variable", match: /\$[a-zA-Z_]\w*/ },
  { kind: "keyword", match: /\b(IF|THEN|ELSE|SUM)\b/ },
  { kind: "number", match: /\b\d+(?:\.\d+)?\b/ },
  { kind: "operator", match: /[+\-*/=<>!]+/ },
]);

renderFormula(`IF $price > 10 THEN "ok"`);

highlight.presets.shell(`if [ "$USER" ]; then # hi`);
highlight.presets.code(`const x = "ok"; // hi`);
highlight.presets.sql(`SELECT id FROM users WHERE email = $1`);
```

`highlight.compile` returns a reusable highlighter. Create it once and call the
returned function during editor input events. Rule order is priority: at each
cursor position the first matching rule wins, so put comments and strings
before keywords. The built-in SQL preset is shallow and dependency-free: it
highlights common comments, strings, quoted identifiers, parameters, numbers,
keywords, functions, and operators without attempting dialect-specific parsing.

The code and SQL presets highlight unfinished block comments through EOF.
Other delimited tokens retain their existing output. Failed quoted-token scans
are cached through EOF; failed SQL bracket-identifier and shell `${...}` scans
are cached through the newline or EOF. Repeated openers therefore do not rescan
the same suffix. The code preset has no separate regex-literal rule.
Custom `highlight.compile` rules remain caller-owned; their regex complexity
is not bounded by the compiler.

## searchParams

Typed URL search parameter serialization with smart coercion.

```ts
import { searchParams } from "@k2b/stdlib";

// Deserialize with type coercion (booleans, numbers, JSON)
const params = searchParams.deserialize<{ page: number; active: boolean }>(
  new URLSearchParams("page=2&active=true"),
);
// { page: 2, active: true }

// Serialize (removes null/undefined/false/"")
searchParams.serialize({ page: 2, active: true }); // "page=2&active=true"

// Watch for URL changes (popstate)
const cleanup = searchParams.onChange<{ page: number }>((p) => console.log(p.page));
```

## cache

In-memory TTL cache with lazy loading and cleanup hooks.

```ts
import { createCache } from "@k2b/stdlib";

const cache = createCache<User>({ ttl: 5 * 60_000 });
await cache.set("user:1", { name: "Alice" });
const user = await cache.get("user:1");

// Auto-fetching on miss
const apiCache = createCache<Response>({
  ttl: 30 * 60_000,
  onMiss: (key) => fetch(`/api/${key}`).then((r) => r.json()),
  beforePurge: (key) => console.log(`evicted: ${key}`),
});
const data = await apiCache.get("users"); // fetches on first call

// Updater function
await cache.set("count", (prev) => (prev ?? 0) + 1);

cache.has("user:1"); // true
cache.size();        // 1
cache.clear();
```
