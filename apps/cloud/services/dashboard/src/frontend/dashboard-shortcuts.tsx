import { Button, Choice, Dialog, Field, IconInput, Input, Select, useLocale, usePhone } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import {
  DASHBOARD_MAX_HREF_LENGTH,
  DASHBOARD_MAX_TITLE_LENGTH,
  type DashboardAppSummary,
  type DashboardShortcut,
  isSafeDashboardShortcutHref,
  normalizeDashboardShortcutHref,
} from "../shared";
import { dashboardMessages } from "./messages";
import type { ShortcutPlace } from "./start-port";

const useDashboardText = () => {
  const locale = useLocale();
  return () => dashboardMessages.resolve([locale()]).t;
};

/** The places of the shortcut line, each resolved from its app or its link. */
export const resolveShortcuts = (shortcuts: readonly DashboardShortcut[], apps: readonly DashboardAppSummary[]): ShortcutPlace[] => {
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
 * The dialog that adds a shortcut, an app or a link; `onAdd` gets it without saving it: the board saves it with Done.
 */
export function ShortcutDialog(props: {
  open: boolean;
  apps: readonly DashboardAppSummary[];
  onOpenChange: (open: boolean) => void;
  onAdd: (shortcut: DashboardShortcut) => void;
}) {
  const t = useDashboardText();
  const phone = usePhone();
  const [kind, setKind] = createSignal<"app" | "link">(props.apps.length > 0 ? "app" : "link");
  const [appId, setAppId] = createSignal(props.apps[0]?.id ?? "");
  const [title, setTitle] = createSignal("");
  const [href, setHref] = createSignal("");
  const [icon, setIcon] = createSignal("ti ti-link");
  const normalizedHref = () => normalizeDashboardShortcutHref(href());
  const hrefError = () => (!href().trim() || isSafeDashboardShortcutHref(normalizedHref()) ? undefined : t().urlHint);
  const canSubmit = () =>
    kind() === "app" ? Boolean(appId()) : title().trim().length > 0 && href().trim().length > 0 && hrefError() === undefined;
  const submit = () => {
    if (!canSubmit()) return;
    props.onAdd(
      kind() === "app"
        ? { id: crypto.randomUUID(), kind: "app", appId: appId() }
        : { id: crypto.randomUUID(), kind: "link", title: title().trim(), href: normalizedHref(), icon: icon() },
    );
    setTitle("");
    setHref("");
  };
  const titleField = () => (
    <Field label={t().titleLabel} required>
      <Input value={title()} onInput={setTitle} maxLength={DASHBOARD_MAX_TITLE_LENGTH} placeholder="Docs" />
    </Field>
  );
  // the hint and the error say the same, so an error takes the hint's room and moves nothing
  const addressField = () => (
    <Field label={t().url} required hint={t().urlHint} error={hrefError()}>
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
  );
  const linkFields = () => (
    <>
      {/* on the phone below each other: an address needs the whole line */}
      <Show
        when={phone()}
        fallback={
          <Field.Row>
            {titleField()}
            {addressField()}
          </Field.Row>
        }
      >
        {titleField()}
        {addressField()}
      </Show>
      <Field label={t().icon}>
        <IconInput
          clearable={false}
          value={icon()}
          onChange={(value) => {
            if (value) setIcon(value);
          }}
        />
      </Field>
    </>
  );
  return (
    <Dialog
      title={t().addShortcut}
      wide
      open={props.open}
      onOpenChange={props.onOpenChange}
      foot={
        <>
          <Button onClick={() => props.onOpenChange(false)}>{t().cancel}</Button>
          <Button variant="primary" icon="plus" disabled={!canSubmit()} onClick={submit}>
            {t().add}
          </Button>
        </>
      }
    >
      <Show when={props.apps.length > 0} fallback={linkFields()}>
        <Choice
          name="kind"
          label={t().shortcutType}
          cards
          value={kind()}
          onChange={(value) => setKind(value === "link" ? "link" : "app")}
          options={[
            { value: "app", label: t().app, mark: { icon: "apps" }, meta: t().appHint },
            { value: "link", label: t().link, mark: { icon: "link" }, meta: t().linkHint },
          ]}
        />
        <Field.Swap
          shown={kind()}
          versions={{
            app: (
              <Field label={t().appLabel} required>
                <Select value={appId()} onChange={setAppId} options={props.apps.map((app) => ({ value: app.id, label: app.name }))} />
              </Field>
            ),
            link: linkFields(),
          }}
        />
      </Show>
    </Dialog>
  );
}
