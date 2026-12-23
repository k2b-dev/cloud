import { Empty, Illustration } from "@k2b/ui/v2";
import { For, type JSX, Show } from "solid-js";

/** Mail-specific sections and details inside the shared Code history. */
/** A state's dot: neutral when all is well, `warn` and `bad` for a problem (the mockup's `.dot`). */
export type PortTone = "neutral" | "warn" | "bad";

const Dot = (props: { tone: PortTone }) => <span class="dot" data-tone={props.tone} aria-hidden="true" />;

/** The body of Mail's tab in the shared Code view: the head's edge and the content's measure of 1040 px. */
export const CodeBodyPort = (props: { children: JSX.Element }) => <div class="mail-cp cbody">{props.children}</div>;

/**
 * The retired rules above the history (code-ueberall v4, Mail's tab `mailRules()`): a quiet lead, then one row per rule
 * with its name and when it last ran (the mockup's `.tb`); a count of the rest under it, or the shared empty state.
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
    <Show when={props.rows.length > 0} fallback={<Empty illustration={<Illustration name="welcome" />} text={props.none} />}>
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

/** A small fact in an opened line, such as "Rückgängig gemacht von …" or how many steps are not shown. */
export const NotePort = (props: { children: JSX.Element }) => <p class="note">{props.children}</p>;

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
