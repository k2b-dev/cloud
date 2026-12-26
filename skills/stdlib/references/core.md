# Core

Import from `@k2b/stdlib` except for [QR](#qr).
Where a group also exports its functions by name, omit the prefix for a direct import.

```ts
import { dates, formatDate, money } from "@k2b/stdlib";

const date = new Date("2026-01-01T00:00:00Z");
const label = formatDate(date, { locale: "en", timeZone: "UTC" });
const key = dates.formatDateKey(date, { timeZone: "UTC" });
const total = money.fromDecimal("12.50", { currency: "EUR" });
```

## Service results

Use named imports. Check `result.ok` before reading `data` or `error`.
`unwrap` throws an Error carrying the service fields on failure.
`tryCatch` passes through service errors. Map other errors to a safe message.
The default exposes the original message. A throwing mapper produces `INTERNAL`.
`isServiceError` checks string code and message and numeric status only.
`paginate` floors inputs. Page defaults to 1 and `perPage` to 20. Both start at 1.
The maximum `perPage` is 1000.

```text
ok: () => Result<void, never>
ok: <T>(data: T) => Result<T, never>
okMany: <T>(items: T[], info: { page: number; perPage: number; total: number }) => Result<Paginated<T>, never>
fail: <E extends ServiceError>(error: E) => Result<never, E>
err.badInput: (message: string) => { code: "BAD_INPUT"; message: string; status: 400 }
err.unauthenticated: (message?: string | undefined) => { code: "UNAUTHENTICATED"; message: string; status: 401 }
err.forbidden: (message?: string | undefined) => { code: "FORBIDDEN"; message: string; status: 403 }
err.notFound: (message: string) => { code: "NOT_FOUND"; message: string; status: 404 }
err.conflict: (message: string) => { code: "CONFLICT"; message: string; status: 409 }
err.tooManyRequests: (message?: string | undefined) => { code: "TOO_MANY_REQUESTS"; message: string; status: 429 }
err.internal: (message?: string | undefined) => { code: "INTERNAL"; message: string; status: 500 }
err.unavailable: (message?: string | undefined) => { code: "UNAVAILABLE"; message: string; status: 503 }
paginate: (params?: PageParams) => { page: number; perPage: number; offset: number }
unwrap: <T>(result: Result<T>) => T
isServiceError: (value: unknown) => value is ServiceError
tryCatch: <T>(fn: () => Promise<T>, onError?: (error: unknown) => ServiceError) => Promise<Result<T>>
```

```text
type ServiceErrorCode =
  | "BAD_INPUT"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "TOO_MANY_REQUESTS"
  | "INTERNAL"
  | "UNAVAILABLE";
interface ErrorCatalog {}
type ServiceError<C extends string = string> = {
  code: C;
  message: string;
  key?: string;
  params?: Readonly<Record<string, unknown>>;
  status: 400 | 401 | 403 | 404 | 405 | 406 | 408 | 409 | 410 | 412 | 413 | 415 | 416 | 421 | 422 | 429 | 500 | 501 | 502 | 503 | 504;
};
type Result<T = void, E extends ServiceError = ServiceError> = { ok: true; data: T } | { ok: false; error: E };
type PageParams = {
  page?: number;
  perPage?: number;
};
type Paginated<T> = {
  items: T[];
  page: number;
  perPage: number;
  total: number;
  hasNext: boolean;
};
```

Each `err` factory also has this keyed overload. The following helper types are local.
`C` and `S` are the code and status shown above. A keyed message defaults to its key.
Augment `ErrorCatalog` with the params type for each key. Use `void` for no params.
Keep the inference guard on the input when deriving a contract for a union of keys.

```ts
import { err } from "@k2b/stdlib";

declare module "@k2b/stdlib" {
  interface ErrorCatalog {
    "common.itemMissing": void;
    "common.labelLength": { max: number };
  }
}

err.notFound({ key: "common.itemMissing" });
err.badInput({ key: "common.labelLength", params: { max: 100 } });
```

```text
type ErrorKey = keyof ErrorCatalog extends never ? string : keyof ErrorCatalog & string;
type ValidKey<K> = keyof ErrorCatalog extends never ? unknown : [K] extends [ErrorKey] ? { key: ErrorKey } : never;
type CatalogMessage<K> = K extends keyof ErrorCatalog
  ? { key: K } & (ErrorCatalog[K] extends void ? { params?: never } : { params: ErrorCatalog[K] })
  : never;
type KeyedMessage<K extends string, P> = { message?: string } & (keyof ErrorCatalog extends never
  ? { key: K; params?: P }
  : NoInfer<CatalogMessage<K>>);
type KeyedResult<K extends string, P> = { message?: string } & (keyof ErrorCatalog extends never
  ? { key: NoInfer<K>; params?: P }
  : CatalogMessage<NoInfer<K>>);
```

```text
<const K extends string, const P extends ServiceError["params"] = undefined>(
  input: { key: K } & ValidKey<K> & KeyedMessage<K, P>
) => { code: C; message: string; status: S } & KeyedResult<K, P>
```

`notFound` appends `" not found"` to a string. `conflict` takes a full message.
Default messages in factory order are `Authentication required`,
`Insufficient permissions`, `Too many requests`, `Internal server error` and
`Service unavailable` for the five optional strings.

```ts
import { err, fail, ok, tryCatch } from "@k2b/stdlib";

async function readItem(load: () => Promise<string | null>) {
  const result = await tryCatch(load, () => err.unavailable());
  if (!result.ok) return result;
  return result.data === null ? fail(err.notFound("Item")) : ok(result.data);
}
```

## Money

`Money.amount` is a safe integer in minor units. Use uppercase supported currency codes.
Keep currencies equal and supply currency for an empty sum. `fromDecimal` takes
canonical decimal strings without grouping, whitespace or exponents. `parse` takes
localized numeric text with an explicit locale and accepts grouping that matches that
locale. Omit currency symbols. Excess fractional digits require explicit rounding.
Tax takes percent strings such as `"19"`. Allocation needs nonnegative weights
with positive sum. Use strings for fractional weights.

Tax rates must be nonnegative. `taxFromNet` rounds tax and derives gross. `taxFromGross`
rounds net and derives tax. Choose per-line or total rounding explicitly. Allocation
uses largest remainders, breaks ties in input order and mirrors the result for negative
totals. Numeric weights must be safe integers.

Each pair names the same function.

```text
money.currencyDigits / moneyCurrencyDigits: (currency: string) => number
money.fromMinor / moneyFromMinor: (amount: number, currency: string) => Money
money.fromDecimal / moneyFromDecimal: (value: string, options: MoneyDecimalOptions) => Money
money.toDecimal / moneyToDecimal: (value: Money) => string
money.parse / moneyParse: (value: string, options: MoneyParseOptions) => Money
money.format / moneyFormat: (value: Money, options: MoneyFormatOptions) => string
money.add / moneyAdd: (a: Money, b: Money) => Money
money.subtract / moneySubtract: (a: Money, b: Money) => Money
money.sum / moneySum: (values: readonly Money[], options?: { currency: string; }) => Money
money.compare / moneyCompare: (a: Money, b: Money) => -1 | 0 | 1
money.multiply / moneyMultiply: (value: Money, factor: string, options: MoneyRoundingOptions) => Money
money.divide / moneyDivide: (value: Money, divisor: string, options: MoneyRoundingOptions) => Money
money.taxFromNet / moneyTaxFromNet: (net: Money, options: MoneyTaxOptions) => MoneyTax
money.taxFromGross / moneyTaxFromGross: (gross: Money, options: MoneyTaxOptions) => MoneyTax
money.allocate / moneyAllocate: (total: Money, weights: readonly (number | string)[]) => Money[]
```

```text
type Money = { readonly amount: number; readonly currency: string };
type MoneyRounding = "half-up" | "half-even" | "toward-zero";
type MoneyRoundingOptions = { rounding: MoneyRounding };
type MoneyDecimalOptions = { currency: string; rounding?: MoneyRounding };
type MoneyParseOptions = MoneyDecimalOptions & { locale: string };
type MoneyFormatOptions = { locale: string };
type MoneyTaxOptions = MoneyRoundingOptions & { percent: string };
type MoneyTax = { net: Money; tax: Money; gross: Money };
```

## Decimal

`Decimal` stores an exact fraction. Use `quotient` to defer rounding.
`divide` and `round` require a mode. Scales are integers from 0 to `DECIMAL_MAX_SCALE` (100).
A lossy conversion without a rounding mode throws `RangeError`. Use safe integers
or bigint for scaled input. Parse localized text with `parse`.

`Decimal` contains bigint numerator and denominator fields. Ordinary `JSON.stringify`
cannot serialize it. Persist decimal text or checked scaled integers. `toSafeScaled`
throws `RangeError` on unsafe integer output. `toScaled` returns bigint.

Each pair names the same function.

```text
decimal.fromScaled / decimalFromScaled: (amount: bigint | number, scale: number) => Decimal
decimal.fromDecimal / decimalFromDecimal: (value: string) => Decimal
decimal.add / decimalAdd: (a: Decimal, b: Decimal) => Decimal
decimal.subtract / decimalSubtract: (a: Decimal, b: Decimal) => Decimal
decimal.multiply / decimalMultiply: (a: Decimal, b: Decimal) => Decimal
decimal.quotient / decimalQuotient: (a: Decimal, b: Decimal) => Decimal
decimal.sum / decimalSum: (values: readonly Decimal[]) => Decimal
decimal.compare / decimalCompare: (a: Decimal, b: Decimal) => -1 | 0 | 1
decimal.toScaled / decimalToScaled: (value: Decimal, options: DecimalScaleOptions) => bigint
decimal.toSafeScaled / decimalToSafeScaled: (value: Decimal, options: DecimalScaleOptions) => number
decimal.round / decimalRound: (value: Decimal, options: DecimalRoundingOptions) => Decimal
decimal.divide / decimalDivide: (a: Decimal, b: Decimal, options: DecimalRoundingOptions) => Decimal
decimal.toDecimal / decimalToDecimal: (value: Decimal, options: DecimalScaleOptions) => string
decimal.parse / decimalParse: (value: string, options: { locale: string; }) => Decimal
decimal.format / decimalFormat: (value: Decimal, options: DecimalFormatOptions) => string
decimal.fromMoney / decimalFromMoney: (value: Money) => Decimal
decimal.toMoney / decimalToMoney: (value: Decimal, options: { currency: string; rounding?: DecimalRounding; }) => Money
```

```text
type Decimal = { readonly numerator: bigint; readonly denominator: bigint };
type DecimalRounding = MoneyRounding;
type DecimalScaleOptions = { scale: number; rounding?: DecimalRounding };
type DecimalRoundingOptions = { scale: number; rounding: DecimalRounding };
type DecimalFormatOptions = DecimalScaleOptions & { locale: string };
```

## Encoding

`encoding` exposes these named functions. Strict Base64 accepts standard and URL-safe
alphabets, rejects whitespace and requires length divisible by four. Hex requires
pairs. Base32 ignores case and padding. Base62 encoding requires a nonnegative
safe integer. Minimum length defaults to 1.

```text
encoding.toBase64: (bytes: Uint8Array) => string
encoding.fromBase64: (base64: string) => Uint8Array
encoding.fromBase64Strict: (base64: string) => Uint8Array
encoding.toHex: (bytes: Uint8Array) => string
encoding.fromHex: (hex: string) => Uint8Array
encoding.toBase32: (bytes: Uint8Array) => string
encoding.fromBase32: (base32: string) => Uint8Array
encoding.toBase62: (num: number, minLength?: number) => string
encoding.fromBase62: (str: string) => number
```

## Crypto and passwords

Import `common`, `asymmetric`, `symmetric` and `totp` directly or use
`crypto.common`, `crypto.asymmetric`, `crypto.symmetric` and `crypto.totp`.
`randomIndex` is a separate export. It returns zero for max at most 1.
Otherwise, pass an integer up to 2³². The upper bound is exclusive.

- `hash` returns SHA-256 hex. Use `fnv1aHash` only for non-security tasks.
  `readableId` defaults to groups 3, 4, 3, 4. `generateKey` takes bytes (32 by default) and returns hex.
  ULID uses Unix milliseconds (default now). Monotonic mode increments the suffix
  for consecutive monotonic calls at the same timestamp. Never use these IDs as secrets.
- Pass all fields from `sign` to `verify` along with the message and public key.
  `maxAge` defaults to 3600000 ms. Nonpositive or nonfinite values reject with `TypeError`.
  Future skew tolerance is 30000 ms. `strict` defaults to false. Enable it for
  version 2 signatures with the low-S requirement. Handle replay separately.
- Symmetric encryption defaults to PBKDF2 for passwords. Use `stretched: false`
  only for random hex key material such as `common.generateKey()`. Decryption reads the mode.
  Handle rejected promises for invalid keys or ciphertext.
- TOTP uses six digits and 30-second steps. The window counts steps on each side.
  It defaults to 1, rounds down and caps at 10. Negative or nonfinite windows
  throw `TypeError`. Invalid Base32 characters throw an ordinary `Error`.
- The provisioning URI contains the shared secret. Show it only through a trusted
  enrollment channel. Encrypt the secret at rest and verify the first code with
  `totp.verify` before enabling the factor.

```text
randomIndex: (max: number) => number
common.hash: (s: string | Uint8Array) => Promise<string>
common.fnv1aHash: (s: string) => string
common.readableId: (...pattern: number[]) => string
common.uuid: () => `${string}-${string}-${string}-${string}-${string}`
common.ulid: (options?: UlidOptions) => string
common.generateKey: (length?: number) => string
asymmetric.generate: () => Promise<{ privateKey: string; publicKey: string }>
asymmetric.sign: (data: { privateKey: string; message: string }) => Promise<{ nonce: string; timestamp: number; signature: string; v: number }>
asymmetric.verify: (data: { publicKey: string; signature: string; nonce: string; timestamp: number; message: string; maxAge?: number; v?: number; strict?: boolean }) => Promise<boolean>
asymmetric.encrypt: (data: { payload: string; publicKey: string }) => Promise<string>
asymmetric.decrypt: (data: { payload: string; privateKey: string }) => Promise<string>
symmetric.encrypt: (data: { payload: string; key: string; stretched?: boolean }) => Promise<string>
symmetric.decrypt: (data: { payload: string; key: string }) => Promise<string>
totp.create: (data: { label: string; issuer: string }) => Promise<{ uri: string; secret: string }>
totp.verify: (data: { token: string; secret: string; window?: number }) => Promise<boolean>
```

```text
type UlidOptions = {
  timestamp?: number | Date;
  monotonic?: boolean;
};
```

`password.random` defaults to 20 characters (4–64), uppercase and numbers on,
symbols off. `memorable` defaults to four full words (3–10) joined by `-`.
Capitals, an extra digit and an extra symbol are opt-in. `pin` defaults to six
digits (3–12). Strength is an estimate.

```text
password.random: (options?: RandomPasswordOptions) => string
password.memorable: (options?: MemorablePasswordOptions) => string
password.pin: (options?: PinPasswordOptions) => string
password.strength: (pw: string) => PasswordStrength
```

```text
type PasswordStrength = {
  entropy: number;
  score: 0 | 1 | 2 | 3 | 4;
  label: "very weak" | "weak" | "fair" | "strong" | "very strong";
  crackTime: string;
  feedback: string[];
};
type RandomPasswordOptions = {
  length?: number;
  uppercase?: boolean;
  numbers?: boolean;
  symbols?: boolean;
};
type MemorablePasswordOptions = {
  words?: number;
  capitalize?: boolean;
  fullWords?: boolean;
  separator?: string;
  addNumber?: boolean;
  addSymbol?: boolean;
};
type PinPasswordOptions = {
  length?: number;
};
```

## Dates and calendars

`dates` exposes these named functions. Set locale and time zone explicitly for SSR.
`formatDate` and `formatDateTime` default to English and UTC. Calendar helpers
can use the runtime zone. `firstDayOfWeek` overrides `weekStartsOn`. Monday (1)
is the default. Pass `base` for deterministic relative dates. The default is now.

- `normalizeTimeZone` falls back to UTC. Validate first if an invalid zone must fail.
  Use `YYYY-MM-DDTHH:mm` with optional seconds and milliseconds for local input.
  DST disambiguation defaults to `"reject"`. Gaps also reject `"earlier"`.
  `instantToZonedInput` returns minute precision.
- Month indices start at zero. Grids have four to six weeks. Five years either side of
  the current year are available. `buildCalendarUrl` always sets `view=calendar`. It
  sets `cv`, `cd` and `item` from the supplied view, date and item and removes each
  parameter whose value is absent. A missing or unparseable date falls back to today.
- Recurrence weekdays start at Sunday (0). Interval defaults to 1.
  Use `formatRecurrenceParts` for localized sentences. `formatRecurrence` has English framing.
- `publicHolidays` accepts `"DE"` or a German state such as `"DE-BY"`.
  Unsupported regions and years outside integer 1995–9999 throw `RangeError`.
  Translate `HolidayKey` in the application.
- `"DE"` returns nationwide holidays only. State codes include nationwide and applicable
  state holidays. Municipal exceptions are excluded. Different holiday keys can share a
  date, so avoid using the date alone as a unique key.

```text
dates.publicHolidays: (year: number, region: HolidayRegion) => Holiday[]
dates.isValidTimeZone: (value: string | null | undefined) => boolean
dates.normalizeTimeZone: (value: string | null | undefined, fallback?: string | null | undefined) => string
dates.zonedDateTimeToInstant: (input: string, timeZone: string, options?: ZonedDateTimeToInstantOptions) => string
dates.instantToZonedInput: (input: string | Date, timeZone: string) => string
dates.formatDate: (input: string | Date, context?: DateContext & { style?: "numeric" }) => string
dates.formatDateTime: (input: string | Date, context?: DateContext) => string
dates.formatDateTimeRelative: (input: string | Date, relative?: RelativeDateTimeContext) => string
dates.formatDateRelative: (input: string | Date, context?: RelativeDateContext) => string
dates.formatTimeSpan: (input: string | Date, context?: RelativeDateContext) => string
dates.formatDuration: (from: string | Date, to: string | Date, context?: DateContext) => string
dates.formatMonthYear: (date: Date, context?: DateContext) => string
dates.formatDayNumber: (date: Date, context?: DateContext) => string
dates.formatWeekdayShort: (date: Date, context?: DateContext) => string
dates.formatWeekdayLong: (date: Date, context?: DateContext) => string
dates.formatFullDate: (date: Date, context?: DateContext) => string
dates.formatRecurrenceParts: (rule: RecurrenceRule, context?: DateContext) => RecurrenceParts
dates.formatRecurrence: (rule: RecurrenceRule, context?: DateContext) => string
dates.formatDateShort: (date: Date, context?: DateContext) => string
dates.formatDateKey: (input: string | Date, context?: DateContext) => string
dates.formatTime: (input: string | Date, context?: DateContext) => string
dates.isToday: (date: Date, context?: DateContext) => boolean
dates.isSameMonth: (date: Date, refDate: Date, context?: DateContext) => boolean
dates.isSameDay: (a: Date, b: Date, context?: DateContext) => boolean
dates.startOfDay: (input: string | Date, context?: DateContext) => Date
dates.endOfDay: (input: string | Date, context?: DateContext) => Date
dates.addMonths: (date: Date, n: number, context?: DateContext) => Date
dates.addWeeks: (date: Date, n: number, context?: DateContext) => Date
dates.addDays: (date: Date, n: number, context?: DateContext) => Date
dates.startOfMonth: (date: Date, context?: DateContext) => Date
dates.startOfWeek: (date: Date, context?: DateContext) => Date
dates.today: (context?: DateContext) => Date
dates.addZoned: (input: string, options: ZonedAddOptions) => string
dates.addZonedInstant: (input: string | Date, options: ZonedAddOptions) => string
dates.getMonthGrid: (year: number, month: number, context?: DateContext) => Date[][]
dates.getWeekDays: (date: Date, context?: DateContext) => Date[]
dates.getDateRange: (view: "month" | "week", date: Date, context?: DateContext) => { from: Date; to: Date }
dates.itemOnDate: (item: CalendarItemLike, date: Date, context?: DateContext) => boolean
dates.getDayItems: <T extends CalendarItemLike>(items: T[], date: Date, context?: DateContext) => T[]
dates.weekdays: (context?: DateContext) => string[]
dates.months: (context?: DateContext) => string[]
dates.getYearOptions: (context?: DateContext) => number[]
dates.buildCalendarUrl: (baseUrl: string, params: CalendarUrlParams, context?: DateContext) => string
dates.parseCalendarDate: (param: string | undefined, context?: DateContext) => Date
```

```text
type DateContext = {
  timeZone?: string;
  locale?: string;
  weekStartsOn?: 0 | 1;
  firstDayOfWeek?: 0 | 1;
};
type RelativeDateContext = DateContext & {
  base?: string | Date;
};
type RelativeDateTimeContext = RelativeDateContext & {
  style?: "long" | "short";
};
type DstDisambiguation = "compatible" | "earlier" | "later" | "reject";
type ZonedDateTimeToInstantOptions = {
  disambiguation?: DstDisambiguation;
};
type ZonedAddOptions = ZonedDateTimeToInstantOptions & {
  timeZone: string;
  years?: number;
  months?: number;
  weeks?: number;
  days?: number;
  hours?: number;
  minutes?: number;
};
type CalendarItemLike = {
  startsAt: string | null;
  endsAt: string | null;
  deadline: string | null;
};
type CalendarUrlParams = {
  view?: "month" | "week";
  date?: Date;
  item?: string;
};
type RecurrenceFrequency = "daily" | "weekly" | "monthly" | "yearly";
type RecurrenceRule = {
  freq: RecurrenceFrequency;
  interval?: number;
  byWeekday?: number[];
  until?: string | Date;
  count?: number;
};
type RecurrenceParts = {
  every: string;
  weekdays?: string;
  until?: string;
  count?: number;
};
```

```text
type GermanState = "BW" | "BY" | "BE" | "BB" | "HB" | "HH" | "HE" | "MV" | "NI" | "NW" | "RP" | "SL" | "SN" | "ST" | "SH" | "TH";
type HolidayRegion = "DE" | `DE-${GermanState}`;
type HolidayKey =
  | "new-year"
  | "epiphany"
  | "womens-day"
  | "good-friday"
  | "easter-sunday"
  | "easter-monday"
  | "labour-day"
  | "liberation-day"
  | "ascension-day"
  | "whit-sunday"
  | "whit-monday"
  | "corpus-christi"
  | "uprising-1953"
  | "assumption-day"
  | "childrens-day"
  | "german-unity-day"
  | "reformation-day"
  | "all-saints-day"
  | "repentance-day"
  | "christmas-day"
  | "boxing-day";
type Holiday = {
  date: string;
  key: HolidayKey;
  nationwide: boolean;
};
```

## Messages

`i18n.define` aliases `defineCatalog`. The other functions also appear under `i18n`
with the same names. `ValidateMessages` is local. Resolve a catalog for each request.
Requested tags match case-insensitively with progressive subtag removal.
Translations inherit from parent locales and the base. `check()` reports missing
and extra keys. Language parsing sorts by descending quality and ignores wildcard,
empty and nonpositive or nonfinite quality entries. Lists default to long conjunctions.

```text
defineCatalog: <BaseLocale extends string, M extends Record<BaseLocale, MessageRecord>>(config: { baseLocale: BaseLocale; messages: M & ValidateMessages<BaseLocale, M> }) => Catalog<M[BaseLocale]>
i18n.parseAcceptLanguage: (header: string | null | undefined) => string[]
i18n.plural: (count: number, locale: string | undefined, forms: PluralForms) => string
i18n.formatList: (items: readonly string[], locale?: string, options?: FormatListOptions) => string
i18n.compare: (locale?: string, options?: Intl.CollatorOptions) => ((a: string, b: string) => number)
```

```text
type Message = string | ((params: never) => string);
type MessageRecord = Record<string, Message>;
type CompatibleMessages<Base extends MessageRecord> = {
  [K in keyof Base]?: Base[K];
};
type ValidateMessages<BaseLocale extends string, M> = {
  [L in keyof M]: L extends BaseLocale
    ? M[L]
    : M extends Record<BaseLocale, infer Base extends MessageRecord>
      ? CompatibleMessages<Base>
      : never;
};
type CatalogIssue = {
  locale: string;
  missing: string[];
  extra: string[];
};
type Catalog<Base extends MessageRecord> = {
  baseLocale: string;
  locales: string[];
  resolve: (requested?: readonly string[]) => { locale: string; t: Base };
  check: () => CatalogIssue[];
};
type PluralForms = {
  zero?: string;
  one?: string;
  two?: string;
  few?: string;
  many?: string;
  other: string;
};
type FormatListOptions = {
  type?: "conjunction" | "disjunction" | "unit";
  style?: "long" | "short" | "narrow";
};
```

```ts
import { i18n } from "@k2b/stdlib";

const catalog = i18n.define({
  baseLocale: "en",
  messages: { en: { color: "Color" }, "en-GB": { color: "Colour" } },
});
const { t } = catalog.resolve(i18n.parseAcceptLanguage("en-GB,en;q=0.8"));
```

## Cache and timing

`cache.create` aliases `createCache`. TTL is in milliseconds (default 1800000).
Expired entries count as absent. Concurrent misses can run `onMiss` independently.
An updater receives the live value or null. Bound the key space.

Expiration invokes `beforePurge`, including expiration detected by `get`. Explicit
`delete` and `clear` bypass that hook. Release resource-backed values yourself on
explicit removal.

```text
createCache: <T>(options?: CacheOptions<T>) => Cache<T>
```

```text
type CacheOptions<T> = {
  ttl?: number;
  onMiss?: (key: string) => T | null | Promise<T | null>;
  beforePurge?: (key: string, value: T) => void | Promise<void>;
};
type Cache<T> = {
  get: (key: string) => Promise<T | null>;
  set: (key: string, valueOrUpdater: T | ((current: T | null) => T | Promise<T>)) => Promise<T>;
  delete: (key: string) => void;
  has: (key: string) => boolean;
  clear: () => void;
  size: () => number;
};
```

`timing` exposes these named functions. Delays are milliseconds.
`withMinLoadTime` pads successful calls to 300 ms by default.
`buffer` writes the latest value per key on a timer (5000 ms by default).
It logs rejected writes. `jitter` uses an absolute range. `random` defaults to
[0, 1) before optional step rounding. Use deadlines for countdowns.

```text
timing.withMinLoadTime: <T>(fn: () => Promise<T>, minMs?: number) => Promise<T>
timing.buffer: <T>(fn: (key: string, data: T) => Promise<void>, intervalMs?: number) => ((key: string, data: T) => void)
timing.jitter: (value: number, range: number) => number
timing.sleep: (ms: number) => Promise<void>
timing.random: (min?: number, max?: number, step?: number) => number
timing.shuffle: <T>(array: readonly T[]) => T[]
timing.debounce: <T extends (...args: any[]) => any>(fn: T, delayMs: number) => { call: (...args: Parameters<T>) => void; cancel: () => void; flush: () => void; isPending: () => boolean }
timing.throttle: <T extends (...args: any[]) => any>(fn: T, intervalMs: number) => { call: (...args: Parameters<T>) => void; cancel: () => void }
```

## Streams and URL state

`streaming` exposes both parsers. Consume byte streams with `for await`.
NDJSON skips malformed lines. Validate each decoded record.

```text
streaming.parseSSE: (stream: ReadableStream<Uint8Array>) => AsyncGenerator<SSEEvent>
streaming.parseNDJSON: <T = unknown>(stream: ReadableStream<Uint8Array>) => AsyncGenerator<T>
```

```text
type SSEEvent = { event?: string; data: string; id?: string };
```

`searchParams` exposes these named functions. `MakeOptionalUndefined` is local.
Pass parameters explicitly on the server. Defaults use the current search string
when available. Deserialization coerces values, keeps literal `"null"` as text
and takes the last repeated key. Validate before use. Serialization merges and
returns a string without `?`. Undefined, null, false and empty strings remove keys.
`onChange` watches `popstate` and returns an unsubscribe function.

```text
searchParams.deserialize: <T extends Record<string, any>>(params?: URLSearchParams) => MakeOptionalUndefined<T>
searchParams.serialize: <T extends Record<string, any>>(newParams: MakeOptionalUndefined<T>, params?: URLSearchParams) => string
searchParams.onChange: <T extends Record<string, any>>(callback: (params: MakeOptionalUndefined<T>) => void) => (() => void)
```

```text
type MakeOptionalUndefined<T> = {
  [K in keyof T]?: T[K] | undefined;
};
```

## Text and search

`text` exposes these named functions. Percent input is a ratio. Default zero
decimals and no clamp. Duration input is milliseconds. Currency input uses major
units. The default fallback is `—` for missing or nonfinite numbers, ratios,
durations and currency amounts. Byte formatting defaults to IEC (1024).
Choose SI for 1000. Truncation defaults to the end.

```text
text.slugify: (content: string) => string
text.humanize: (content: string) => string
text.titleify: (content: string) => string
text.pprintNumber: (value: number | null | undefined, options?: PprintNumberOptions) => string
text.pprintPercent: (ratio: number | null | undefined, options?: PprintPercentOptions) => string
text.pprintDurationMs: (milliseconds: number | null | undefined, options?: PprintDurationMsOptions) => string
text.pprintBytesParts: (bytes: number, options?: PprintBytesOptions) => { value: string; unit: string }
text.pprintBytes: (bytes: number, options?: PprintBytesOptions) => string
text.pprintCurrency: (value: number | null | undefined, currency: string, options?: PprintCurrencyOptions) => string
text.truncate: (content: string, limit: number, mode?: "end" | "middle") => string
text.summarize: (content: string, limit: number, mode?: "end" | "middle") => string
text.camelCase: (content: string) => string
text.pascalCase: (content: string) => string
text.snakeCase: (content: string) => string
text.kebabCase: (content: string) => string
```

```text
type PprintNumberOptions = {
  compact?: boolean;
  decimals?: number;
  locale?: string;
  fallback?: string;
};
type PprintPercentOptions = {
  decimals?: number;
  clamp?: boolean;
  locale?: string;
  fallback?: string;
};
type PprintDurationMsOptions = {
  locale?: string;
  fallback?: string;
};
type ByteMode = "iec" | "si";
type PprintBytesOptions = {
  mode?: ByteMode;
  locale?: string;
};
type PprintCurrencyOptions = {
  decimals?: number;
  locale?: string;
  fallback?: string;
};
```

`fuzzy` exposes these named functions. Matching and closest lookup ignore case by
default. Supply `key` for non-string items. The default maximum distance is infinite.
Use `segments` with the target that produced the ranges.

Compare scores only within the same query. Ranges are `[start, endExclusive]` pairs. An
empty query matches every item with score zero and no ranges, subject to the result
limit. `distance` is case-sensitive.

```text
fuzzy.match: (query: string, target: string, opts?: { caseSensitive?: boolean }) => FuzzyMatch | null
fuzzy.filter: <T>(query: string, items: readonly T[], opts?: { key?: (item: T) => string; limit?: number; caseSensitive?: boolean }) => Array<FuzzyHit<T>>
fuzzy.segments: (target: string, ranges: ReadonlyArray<readonly [number, number]>) => FuzzySegment[]
fuzzy.distance: (a: string, b: string) => number
fuzzy.closest: (query: string, choices: readonly string[], opts?: { maxDistance?: number; caseSensitive?: boolean }) => ClosestMatch | null
fuzzySearch: <T>(query: string, items: readonly T[], by: { name: (item: T) => string; text: (item: T) => string }) => T[]
```

`fuzzySearch` is an export of its own, for a catalog of named things: every typed word stands in the name or the
text, and items with the words in their name come first. Only when nothing fits, it
allows small typing mistakes per word (none up to 3 letters, one from 4, two from 8, by the
shorter of the typed and the found word; two swapped letters are one). `fuzzy.filter` matches letters scattered over the whole text, so
use it for short names only.

```text
type FuzzyMatch = {
  score: number;
  ranges: ReadonlyArray<readonly [number, number]>;
};
type FuzzyHit<T> = FuzzyMatch & {
  item: T;
  target: string;
};
type ClosestMatch = {
  value: string;
  distance: number;
  similarity: number;
};
type FuzzySegment = { text: string; match: boolean };
```

## Highlighting

`highlight.compile` defaults to the `hl-` class prefix. Supply styles in the consumer.
Use trusted rules and renderers.

Rule order determines priority. Put comments and strings before keywords. Compile custom
highlighters once and reuse them. `highlight.markdown` preserves syntax characters for
editor overlays. Use a Markdown renderer when you need rendered document content.

```text
highlight.escape: (s: string) => string
highlight.markdown: (text: string, options?: MarkdownOptions) => string
highlight.overlay: (text: string, render: (text: string) => string, options?: OverlayOptions) => string
highlight.compile: (rules: readonly HighlightRule[], options?: CompileOptions) => Highlighter
highlight.presets.shell: (text: string) => string
highlight.presets.code: (text: string) => string
highlight.presets.sql: (text: string) => string
```

```text
type Highlighter = (text: string) => string;
type HighlightRule = {
  kind: string;
  match: RegExp;
};
type CompileOptions = {
  classPrefix?: string;
};
type MarkdownOptions = {
  knownLabels?: ReadonlySet<string>;
};
type OverlayOptions = {
  ghost?: { at: number; text: string };
  anchor?: { at: number };
};
```

## Files, gradients and SVG

`fileIcons` exposes both named lookups. `gradients.gradientPresets` and
`gradients.presets` reference `gradientPresets: GradientPreset[]`.
`gradients.defaultGradient` is `defaultGradient: GradientPreset`, the first preset.
`gradients.getGradientById` and `gradients.getById` alias `getGradientById`.
Unknown IDs return the default. `svg.generateAvatar` aliases `generateSvgAvatar`
and returns UTF-8 bytes. `svg.parseWebpDataUrl` aliases `parseWebpDataUrl`.
A mismatched data URL prefix returns null. Decoding can still fail.

```text
fileIcons.getFileCategory: (item: FileInfoLike) => FileCategory
fileIcons.getFileIcon: (item: FileInfoLike) => string
gradients.getGradientById: (id: string) => GradientPreset
generateSvgAvatar: (id: string, text: string) => Uint8Array
svg.parseWebpDataUrl: (dataUrl: string) => Uint8Array | null
```

```text
type FileInfoLike = {
  name: string;
  type: "file" | "directory";
  mimeType?: string;
};
type FileCategory = "image" | "pdf" | "video" | "audio" | "text" | "code" | "document" | "archive" | "other";
```

```text
type GradientPreset = {
  id: string;
  label: string;
  style: string;
  preview: string;
};
```

## QR

Import `qr` from `@k2b/stdlib/qr` with `lean-qr` installed.
Wi-Fi defaults to WPA. SVG defaults to black on white with minimum correction M.
The option types below are local. Use `Parameters<typeof qr.wifi>[0]` for example.

Pass raw SSIDs and passwords. `qr.wifi` escapes delimiters automatically. For
`qr.event`, supply `start` and `end` in `datetime-local` format such as
`2025-06-15T14:30`, without a time-zone offset.

```text
qr.wifi: (opts: WifiOptions) => string
qr.email: (opts: EmailOptions) => string
qr.tel: (opts: TelOptions) => string
qr.vcard: (opts: VCardOptions) => string
qr.event: (opts: EventOptions) => string
qr.toSvg: (data: string, opts?: RenderOptions) => string
```

```text
type CorrectionLevel = "L" | "M" | "Q" | "H";
type WifiOptions = {
  ssid: string;
  password?: string;
  encryption?: "WPA" | "WEP" | "nopass";
  hidden?: boolean;
};
type EmailOptions = {
  to: string;
  subject?: string;
  body?: string;
};
type TelOptions = {
  number: string;
};
type VCardOptions = {
  firstName: string;
  lastName?: string;
  organization?: string;
  title?: string;
  phone?: string;
  email?: string;
  website?: string;
  street?: string;
  city?: string;
  zip?: string;
  country?: string;
};
type EventOptions = {
  title: string;
  location?: string;
  start?: string;
  end?: string;
  description?: string;
};
type RenderOptions = {
  on?: string;
  off?: string;
  correctionLevel?: CorrectionLevel;
};
```
