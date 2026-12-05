import { For, type JSX, Show } from "solid-js";

/*
 * PORT (MOCKUP-PORT STANDARD, 29.11.) of the approved mockup cloud-dev/m-mail-v2 v2, frame "06-code" (Code des
 * Postfachs, 1440): the history rows of Mail's tab in the shared Code view (index.html `code()`, taste.css
 * `.mark .state .dot`, mail.css `.daypick .hent .hrow .hsub`). Styled by
 * `styles/mail-code.port.css` under `.mail-cp`. These parts only draw; links are plain addresses and every control with
 * behaviour (the day field, buttons) comes in as a slot from @k2b/ui.
 */

/** A state's dot: neutral when all is well, `warn` and `bad` for a problem (the mockup's `.dot`). */
export type PortTone = "neutral" | "warn" | "bad";

const Dot = (props: { tone: PortTone }) => <span class="dot" data-tone={props.tone} aria-hidden="true" />;

/** The Code's sign: the code symbol on a tint of violet, the mark of a mailbox's Code everywhere on the page. */
const CodeMark = (props: { size: 18 }) => (
  <span class="mark" data-size={props.size} aria-hidden="true">
    <i class="ti ti-code" />
  </span>
);

/** Colours of a person's initials, one per name, so the same person looks the same on every line. */
const FACES = ["#0f766e", "#2563eb", "#7c3aed", "#c2410c", "#be185d", "#4d7c0f"];

/** The initials of a person on their colour, the mockup's 18 px avatar among the rows. */
const Face = (props: { name: string }) => {
  const initials = () =>
    props.name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("");
  const color = () => FACES[[...props.name].reduce((sum, char) => sum + (char.codePointAt(0) ?? 0), 0) % FACES.length];
  return (
    <span class="face" style={{ "--cp-face": color() }} aria-hidden="true">
      {initials()}
    </span>
  );
};

/** The body of Mail's tab in the shared Code view: the head's edge and the content's measure of 1040 px. */
export const CodeBodyPort = (props: { children: JSX.Element }) => <div class="mail-cp cbody">{props.children}</div>;

/**
 * The retired rules above the history (code-ueberall v4, Mail's tab `mailRules()`): a quiet lead, then one row per rule
 * with its name and when it last ran (the mockup's `.tb`); a count of the rest under it, or a quiet sentence for none.
 */
export const RulesPort = (props: {
  label: string;
  lead: string;
  columns: { rule: string; until: string };
  rows: { name: string; until: string }[];
  more?: string | undefined;
  none: string;
}) => (
  <section class="sec rules" aria-label={props.label}>
    <p class="lead">{props.lead}</p>
    <Show when={props.rows.length > 0} fallback={<p class="quiet">{props.none}</p>}>
      <table class="tb">
        <thead>
          <tr>
            <th scope="col" class="w">
              {props.columns.rule}
            </th>
            <th scope="col" class="end">
              {props.columns.until}
            </th>
          </tr>
        </thead>
        <tbody>
          <For each={props.rows}>
            {(row) => (
              <tr>
                <td class="w nm" title={row.name}>
                  {row.name}
                </td>
                <td class="end until">{row.until}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </Show>
    <Show when={props.more}>{(more) => <p class="more">{more()}</p>}</Show>
  </section>
);

/** The day's field with its quiet hint beside it (the mockup's `.daypick`); an error of the address stands under it. */
export const DayPickPort = (props: { field: JSX.Element; hint: string; error?: string | undefined }) => (
  <div class="daypick">
    <div class="field">{props.field}</div>
    <span class="hint">{props.hint}</span>
    <Show when={props.error}>{(error) => <p class="error">{error()}</p>}</Show>
  </div>
);

/** A section: its title with the count after it, then its rows, then a quiet link to more (the mockup's `.secA`). */
export const SectionPort = (props: { title: string; count?: number; children: JSX.Element; more?: JSX.Element }) => (
  <section class="sec" aria-label={props.title}>
    <h2>
      {props.title}
      <Show when={props.count !== undefined}>
        <em>{props.count}</em>
      </Show>
    </h2>
    {props.children}
    <Show when={props.more}>
      <p class="more">{props.more}</p>
    </Show>
  </section>
);

export type HistoryWho = { kind: "rule" | "person"; name: string };

/**
 * One line of the history (the mockup's `.hent`): the time, who did it (a rule with the Code's mark, a person with their
 * initials), the conversation, the outcome as dot and word; under it the effects, and while it is open its detail. The
 * line is a link that opens and closes the entry; `run` lines have no conversation and a wider time.
 */
export const HistoryEntryPort = (props: {
  kind: "entry" | "run";
  href: string;
  open: boolean;
  time: string;
  who: HistoryWho;
  subject?: string;
  state: { word: string; tone: PortTone };
  sub?: string | undefined;
  /** `bad`: the sub line is an error, such as a run's failed step (the mockup's red line under a failed run). */
  subTone?: "bad";
  detail?: JSX.Element;
}) => (
  <li class="hent" data-open={props.open ? "" : undefined}>
    <a class="hrow" data-kind={props.kind} href={props.href} aria-expanded={props.open}>
      <span class="t">{props.time}</span>
      <span class="who">
        {props.who.kind === "person" ? <Face name={props.who.name} /> : <CodeMark size={18} />}
        <span class="nm">{props.who.name}</span>
      </span>
      <Show when={props.kind === "entry"}>
        <span class="s">{props.subject}</span>
      </Show>
      <span class="state" data-tone={props.state.tone}>
        <Dot tone={props.state.tone} />
        {props.state.word}
      </span>
    </a>
    <Show when={props.sub}>
      {(sub) => (
        <p class="hsub" data-tone={props.subTone}>
          {sub()}
        </p>
      )}
    </Show>
    <Show when={props.open && props.detail}>
      <div class="hdetail">{props.detail}</div>
    </Show>
  </li>
);

/** The rows of a section. */
export const HistoryListPort = (props: { children: JSX.Element }) => <ul class="hlist">{props.children}</ul>;

/** A quiet sentence in place of rows, such as "Die Regeln haben an diesem Tag nichts getan." */
export const QuietPort = (props: { children: JSX.Element }) => <p class="quiet">{props.children}</p>;

/** The detail of an opened line: a small label, then its lines (reasons, steps), then a link. */
export const DetailPort = (props: { label?: string | undefined; lines: { text: string; state?: { word: string; tone: PortTone } }[] }) => (
  <>
    <Show when={props.label}>{(label) => <p class="dlabel">{label()}</p>}</Show>
    <ul class="dlines">
      <For each={props.lines}>
        {(line) => (
          <li>
            <span class="dtext">{line.text}</span>
            <Show when={line.state}>
              {(state) => (
                <span class="state" data-tone={state().tone}>
                  <Dot tone={state().tone} />
                  {state().word}
                </span>
              )}
            </Show>
          </li>
        )}
      </For>
    </ul>
  </>
);

/** A link at the end of an opened line, such as "Unterhaltung öffnen". */
export const DetailLinkPort = (props: { href: string; children: JSX.Element }) => (
  <a class="dlink" href={props.href}>
    {props.children}
  </a>
);
