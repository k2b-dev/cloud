// MOCKUP PORT: cloud/freeipa-konto-mockup (approved 07.12.2026), drawn by `styles/account.port.css` under `.fa`. This
// module draws only: it imports nothing of @k2b/ui v2, so its markup is free; the screen hands every control in as a
// slot and frames the drawing in a Canvas.
import { For, type JSX, Show } from "solid-js";
import type { OwnAccount, SshKey } from "../../backend/me";
import { readFingerprint } from "../_components/ssh-fingerprint";
import type { AccountMessages } from "./messages";

/** The account's expiry turns into a warning, and extending into the page's one filled action, from this many days on. */
export const EXPIRY_WARNING_DAYS = 14;

/** The contact fields a person changes; the screen draws each as a control. */
export type ContactField = "phone" | "street" | "postalCode" | "city" | "state";

const DAY = 86_400_000;

/** Whole days from `today` to the expiry, 0 on its last day; negative once it passed. */
export const daysUntil = (expiresAt: string, today: string) => Math.floor((Date.parse(expiresAt) - Date.parse(today)) / DAY);

/** A date as the person reads it. Expiries end a day in UTC, so the date is the UTC one, on the server and in the browser. */
export const dateOf = (iso: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(iso));

const KEY_KINDS: Record<string, string> = {
  "ssh-ed25519": "ED25519",
  "ssh-rsa": "RSA",
  "ssh-dss": "DSA",
  "ecdsa-sha2-nistp256": "ECDSA",
  "ecdsa-sha2-nistp384": "ECDSA",
  "ecdsa-sha2-nistp521": "ECDSA",
  "sk-ssh-ed25519@openssh.com": "ED25519-SK",
  "sk-ecdsa-sha2-nistp256@openssh.com": "ECDSA-SK",
};

/**
 * The size of an RSA key in bits, read from its body (RFC 4253: the type, the exponent, then the modulus, each with
 * its length before it, the numbers positive); null for a body that is not one, or for a modulus below the 1024 bits
 * OpenSSH accepts.
 */
export const rsaBits = (body: string): number | null => {
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(body), (sign) => sign.charCodeAt(0));
  } catch {
    return null;
  }
  let at = 0;
  const part = () => {
    if (at + 4 > bytes.length) return null;
    const length = ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;
    if (at + 4 + length > bytes.length) return null;
    const read = bytes.subarray(at + 4, at + 4 + length);
    at += 4 + length;
    return read;
  };
  const type = part();
  const exponent = part();
  const modulus = part();
  if (!type || !exponent || !modulus || at !== bytes.length) return null;
  if (String.fromCharCode(...type) !== "ssh-rsa") return null;
  // an mpint with its high bit set is negative; a zero has no non-zero byte
  const positive = (number: Uint8Array) => number.length > 0 && number[0]! < 0x80 && number.some((byte) => byte !== 0);
  if (!positive(exponent) || !positive(modulus)) return null;
  const first = modulus.findIndex((byte) => byte !== 0);
  const bits = (modulus.length - first - 1) * 8 + (32 - Math.clz32(modulus[first]!));
  return bits >= 1024 ? bits : null;
};

/** A key's name (its comment), its kind (RSA with its size) and FreeIPA's fingerprint. */
export const keyFacts = (key: SshKey, unnamed: string) => {
  const [type = "", body = "", ...comment] = key.key.trim().split(/\s+/);
  const read = key.fingerprint ? readFingerprint(key.fingerprint) : null;
  const bits = type === "ssh-rsa" ? rsaBits(body) : null;
  const kind = KEY_KINDS[type] ?? type;
  return { name: comment.join(" ") || read?.comment || unnamed, kind: bits ? `${kind} ${bits}` : kind, hash: read?.hash ?? "" };
};

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");

const Dash = (props: { text: string | number | null | undefined }) => (
  <>{props.text === null || props.text === undefined || props.text === "" ? <span class="fa-q">–</span> : props.text}</>
);

/** A row of the contact section: its name, and what stands at its end at a fixed width. */
const Setting = (props: { label: string; locked?: string; hint?: string; children: JSX.Element }) => (
  <div class="fa-set">
    <span class="fa-lab">
      <b>
        {props.label}
        <Show when={props.locked}>{(why) => <i class="ti ti-lock" role="img" aria-label={why()} />}</Show>
      </b>
      <Show when={props.hint}>{(hint) => <small>{hint()}</small>}</Show>
    </span>
    {props.children}
  </div>
);

export type AccountDrawingProps = {
  t: AccountMessages;
  locale: string;
  account: OwnAccount;
  /** Today as the server read it, so the days left read the same on the server and in the browser. */
  today: string;
  /** The extend slot: a button, a quiet reason, a done mark or nothing; it keeps one control height. */
  extend: JSX.Element;
  /** The contact section's mark: saved, or nothing; it keeps its place. */
  saved: boolean;
  field: (name: ContactField) => JSX.Element;
  addKey: JSX.Element;
  removeKey: (key: SshKey, name: string) => JSX.Element;
  changePassword: JSX.Element;
};

/**
 * The person's FreeIPA account on one page: the tinted head with its facts and the extend slot, then contact, SSH keys
 * and password, and the Linux facts beside them where the page is wide (below them where it is not).
 */
export function AccountDrawing(props: AccountDrawingProps) {
  const t = () => props.t;
  const expiry = () => {
    const at = props.account.expiresAt;
    if (!at) return null;
    const days = daysUntil(at, props.today);
    return { date: dateOf(at, props.locale), days, soon: days <= EXPIRY_WARNING_DAYS };
  };
  return (
    <div class="fa" data-port="">
      <header class="fa-head" id="konto">
        <div class="fa-head-top">
          <span class="fa-av" aria-hidden="true">
            {initials(props.account.displayName)}
          </span>
          <div class="fa-head-name">
            <h1>{props.account.displayName}</h1>
            <p class="fa-meta">{t().freeIpaAccount}</p>
          </div>
        </div>
        <div class="fa-acts">{props.extend}</div>
        <dl class="fa-facts">
          <div>
            <dt>{t().username}</dt>
            <dd>{props.account.handle}</dd>
          </div>
          <div class="fa-wide">
            <dt>{t().email}</dt>
            <dd>
              <Dash text={props.account.email} />
            </dd>
          </div>
          <div>
            <dt>{t().validUntil}</dt>
            <dd>
              <Show when={expiry()} fallback={t().noExpiry}>
                {(at) => (
                  <Show
                    when={at().soon}
                    fallback={
                      <>
                        {at().date}
                        <span class="fa-q"> · {t().daysLeft({ count: at().days })}</span>
                      </>
                    }
                  >
                    <span class="fa-st" data-tone="warn">
                      {at().date} · {t().inDays({ count: Math.max(0, at().days) })}
                    </span>
                  </Show>
                )}
              </Show>
            </dd>
          </div>
        </dl>
      </header>

      <div class="fa-split">
        <div class="fa-main">
          <section class="fa-sec" id="kontakt" aria-labelledby="fa-kontakt">
            <h2 id="fa-kontakt">
              {t().contact}
              <span class="fa-end">
                <span class="fa-saved" data-on={props.saved ? "" : undefined} role="status">
                  <Show when={props.saved}>
                    <i class="ti ti-check" aria-hidden="true" />
                    {t().saved}
                  </Show>
                </span>
              </span>
            </h2>
            <Setting label={t().phone}>{props.field("phone")}</Setting>
            <Setting label={t().mobile} locked={t().managedByAdministration}>
              <span class="fa-val">
                <Dash text={props.account.mobile} />
              </span>
            </Setting>
            <Setting label={t().street}>{props.field("street")}</Setting>
            <Setting label={t().postalCodeAndCity}>
              <span class="fa-pair">
                {props.field("postalCode")}
                {props.field("city")}
              </span>
            </Setting>
            <Setting label={t().state}>{props.field("state")}</Setting>
            <Setting label={t().employeeType} locked={t().managedByAdministration}>
              <span class="fa-val">
                <Dash text={props.account.employeeType} />
              </span>
            </Setting>
          </section>

          <section class="fa-sec" id="ssh" aria-labelledby="fa-ssh">
            <h2 id="fa-ssh">
              {t().sshKeys}
              <span class="fa-end fa-end-act">{props.addKey}</span>
            </h2>
            <Show when={props.account.sshKeys.length > 0} fallback={<p class="fa-none">{t().noKeys}</p>}>
              <ul class="fa-keys" aria-label={t().sshKeys}>
                <For each={props.account.sshKeys}>
                  {(key) => {
                    const facts = keyFacts(key, t().unnamed);
                    return (
                      <li>
                        <span class="fa-mk" aria-hidden="true">
                          <i class="ti ti-key" />
                        </span>
                        <span class="fa-t">
                          {facts.name}
                          <span> · {facts.kind}</span>
                        </span>
                        <span class="fa-rm">{props.removeKey(key, facts.name)}</span>
                        <span class="fa-fp">{facts.hash}</span>
                      </li>
                    );
                  }}
                </For>
              </ul>
            </Show>
          </section>

          <section class="fa-sec" id="passwort" aria-labelledby="fa-passwort">
            <h2 id="fa-passwort">
              {t().password}
              <Show when={props.account.passwordExpiresAt}>
                {(at) => <em>{t().passwordUntil({ date: dateOf(at(), props.locale) })}</em>}
              </Show>
            </h2>
            <Setting label={t().freeIpaPassword} hint={t().passwordConsequence}>
              <span class="fa-ctl-end">{props.changePassword}</span>
            </Setting>
          </section>
        </div>

        <aside class="fa-ctx" aria-labelledby="fa-linux">
          <section class="fa-sec" id="linux">
            <h2 id="fa-linux">{t().linux}</h2>
            <dl class="fa-kv">
              <dt>{t().uidNumber}</dt>
              <dd>
                <Dash text={props.account.linux.uidNumber} />
              </dd>
              <dt>{t().gidNumber}</dt>
              <dd>
                <Dash text={props.account.linux.gidNumber} />
              </dd>
              <dt>{t().home}</dt>
              <dd>
                <Dash text={props.account.linux.home} />
              </dd>
              <dt>{t().shell}</dt>
              <dd>
                <Dash text={props.account.linux.shell} />
              </dd>
            </dl>
          </section>
        </aside>
      </div>
    </div>
  );
}

/** The extend slot without a button: why the person cannot extend, or the done mark after extending. */
export function ExtendNote(props: { text: string; done?: boolean }) {
  return (
    <span class="fa-why" role={props.done ? "status" : undefined}>
      <Show when={props.done}>
        <i class="ti ti-check" aria-hidden="true" />
      </Show>
      {props.text}
    </span>
  );
}

/** In the page's place: why there is no account to show, and what the person can do. */
export function AccountMessage(props: { icon: string; title: string; text: string; children?: JSX.Element }) {
  return (
    <div class="fa fa-empty" data-port="">
      <div>
        <span class="fa-mk fa-mk-big" aria-hidden="true">
          <i class={`ti ti-${props.icon}`} />
        </span>
        <h1>{props.title}</h1>
        <p>{props.text}</p>
        <Show when={props.children}>
          <div class="fa-empty-act">{props.children}</div>
        </Show>
      </div>
    </div>
  );
}
