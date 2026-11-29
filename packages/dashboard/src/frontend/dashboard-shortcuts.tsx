import { Button, Canvas, Choice, Dialog, Field, Input, Select, useLocale } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import {
  DASHBOARD_MAX_HREF_LENGTH,
  DASHBOARD_MAX_TITLE_LENGTH,
  type DashboardAppSummary,
  type DashboardShortcut,
  isSafeDashboardShortcutHref,
  normalizeDashboardShortcutHref,
} from "../shared";
import { dashboardMessages } from "./messages";
import { iconName } from "./widget-body";

const useDashboardText = () => {
  const locale = useLocale();
  return () => dashboardMessages.resolve([locale()]).t;
};

type ResolvedShortcut = { id: string; title: string; icon: string; href: string; color?: string };

const resolveShortcuts = (shortcuts: readonly DashboardShortcut[], apps: readonly DashboardAppSummary[]): ResolvedShortcut[] => {
  const appById = new Map(apps.map((app) => [app.id, app]));
  return shortcuts.flatMap((shortcut) => {
    if (shortcut.kind === "link") return [{ id: shortcut.id, title: shortcut.title, icon: shortcut.icon, href: shortcut.href }];
    const app = appById.get(shortcut.appId);
    return app
      ? [{ id: shortcut.id, title: shortcut.title ?? app.name, icon: shortcut.icon ?? app.icon, href: app.href, color: app.accent }]
      : [];
  });
};

/**
 * The person's own places in one quiet line under the greeting: each with its mark and name. While the board is
 * arranged each one carries its ×; "+ Verknüpfung" stands at the end in both modes, so the line keeps its shape.
 */
export function DashboardShortcuts(props: {
  shortcuts: readonly DashboardShortcut[];
  apps: readonly DashboardAppSummary[];
  editing: boolean;
  /** While the board is being saved. */
  disabled?: boolean;
  onRemove: (id: string) => void;
  onAdd: () => void;
}) {
  const t = useDashboardText();
  return (
    // ported from cloud-dev/w8-rest v4: each place with its tinted sign, one quiet line (start.port.css). While the board
    // is arranged each place carries its ×, in the same line, so nothing moves.
    <Canvas label={t().dashboardShortcuts}>
      <nav class="db-port db-short" aria-label={t().dashboardShortcuts}>
        <For each={resolveShortcuts(props.shortcuts, props.apps)}>
          {(shortcut) => (
            <span class="db-place">
              <a href={shortcut.href} tabindex={props.editing ? -1 : undefined}>
                <span class="db-mark" style={shortcut.color ? { "--k": shortcut.color } : undefined} aria-hidden="true">
                  <i class={`ti ti-${iconName(shortcut.icon) ?? "link"}`} />
                </span>
                {shortcut.title}
              </a>
              <Show when={props.editing}>
                <Button
                  variant="ghost"
                  icon="x"
                  label={t().removeNamed({ name: shortcut.title })}
                  disabled={props.disabled}
                  onClick={() => props.onRemove(shortcut.id)}
                />
              </Show>
            </span>
          )}
        </For>
        <Button variant="text" icon="plus" disabled={props.disabled} onClick={() => props.onAdd()}>
          {t().addShortcutShort}
        </Button>
      </nav>
    </Canvas>
  );
}

// k2b-ui gap: v2 has no icon picker; a link's symbol is chosen from this short list in a Select, by its word.
const linkIcons = ["link", "world", "file-text", "folder", "calendar", "mail", "table", "chart-bar", "book", "home", "star", "tool"];

/**
 * The dialog that adds a shortcut, an app or a link; `onAdd` gets it without saving it: the board saves it with Done.
 */
export function ShortcutDialog(props: {
  open: boolean;
  apps: readonly DashboardAppSummary[];
  onOpenChange: (open: boolean) => void;
  onAdd: (shortcut: DashboardShortcut) => void;
}) {
  const t = useDashboardText();
  const [kind, setKind] = createSignal<"app" | "link">(props.apps.length > 0 ? "app" : "link");
  const [appId, setAppId] = createSignal(props.apps[0]?.id ?? "");
  const [title, setTitle] = createSignal("");
  const [href, setHref] = createSignal("");
  const [icon, setIcon] = createSignal("link");
  const normalizedHref = () => normalizeDashboardShortcutHref(href());
  const hrefError = () => (!href().trim() || isSafeDashboardShortcutHref(normalizedHref()) ? undefined : t().urlHint);
  const canSubmit = () =>
    kind() === "app" ? Boolean(appId()) : title().trim().length > 0 && href().trim().length > 0 && hrefError() === undefined;
  const submit = () => {
    if (!canSubmit()) return;
    props.onAdd(
      kind() === "app"
        ? { id: crypto.randomUUID(), kind: "app", appId: appId() }
        : { id: crypto.randomUUID(), kind: "link", title: title().trim(), href: normalizedHref(), icon: `ti ti-${icon()}` },
    );
    setTitle("");
    setHref("");
  };
  return (
    <Dialog
      title={t().addShortcut}
      open={props.open}
      onOpenChange={props.onOpenChange}
      foot={
        <>
          <Button closes>{t().cancel}</Button>
          <Button variant="primary" disabled={!canSubmit()} onClick={submit}>
            {t().addShortcut}
          </Button>
        </>
      }
    >
      <Show when={props.apps.length > 0}>
        <Choice
          name="kind"
          label={t().shortcutType}
          value={kind()}
          onChange={(value) => setKind(value === "link" ? "link" : "app")}
          options={[
            { value: "app", label: t().app },
            { value: "link", label: t().link },
          ]}
        />
      </Show>
      <Show
        when={kind() === "app"}
        fallback={
          <>
            <Field label={t().titleLabel} required>
              <Input value={title()} onInput={setTitle} maxLength={DASHBOARD_MAX_TITLE_LENGTH} placeholder="Docs" />
            </Field>
            <Field label={t().url} required error={hrefError()}>
              <Input
                type="url"
                value={href()}
                onInput={setHref}
                inputMode="url"
                autocomplete="url"
                spellcheck={false}
                maxLength={DASHBOARD_MAX_HREF_LENGTH}
                placeholder="example.org"
              />
            </Field>
            <Field label={t().icon}>
              <Select value={icon()} onChange={setIcon} options={linkIcons} />
            </Field>
          </>
        }
      >
        <Field label={t().app} required>
          <Select value={appId()} onChange={setAppId} options={props.apps.map((app) => ({ value: app.id, label: app.name }))} />
        </Field>
      </Show>
    </Dialog>
  );
}
