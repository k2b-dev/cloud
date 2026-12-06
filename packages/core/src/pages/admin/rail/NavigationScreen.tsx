import { PermissionEditor } from "@k2b/cloud/access/v2";
import { coreClient } from "@k2b/cloud/clients/core";
import type { RailShortcut } from "@k2b/cloud/contracts";
import { RailAccessSchema, type RailAdminEntry, RailAdminInputSchema, RailAdminSchema, type RailAdminState } from "@k2b/cloud/contracts";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { navigateTo } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { IconInput, useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Check,
  Choice,
  Dialog,
  Field,
  Input,
  Menu,
  type NavProps,
  Notice,
  Pane,
  Select,
  StatusRow,
  Table,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { leavePage } from "../../leave-page";
import { adminToasts } from "../_area/toasts";
import { railAdminMessages } from "./messages";

export const NAVIGATION_PATH = "/admin/apps/navigation";

type AppOption = { id: string; label: string; icon: string };
type Copy = ReturnType<typeof railAdminMessages.resolve>["t"];

const persist = async (value: RailAdminState, t: Copy, abortSignal: AbortSignal) => {
  const response = await coreClient.admin.core.rail.$put({ json: RailAdminInputSchema.parse(value) }, { init: { signal: abortSignal } });
  if (!response.ok) throw new Error(response.status === 409 ? t.conflict : t.error);
  return RailAdminSchema.parse(await response.json());
};
const everyoneAccess = () =>
  RailAccessSchema.parse({
    id: crypto.randomUUID(),
    principal: { type: "authenticated" },
    permission: "read",
    createdAt: new Date().toISOString(),
  });

export type NavigationScreenProps = {
  nav: NavProps;
  initial: RailAdminState;
  apps: AppOption[];
  /** The open shortcut from the address: an id, "new", or none. */
  open: string | null;
};

/**
 * The shortcuts every person finds in the app bar, a section of Apps on v2: the ordered list, and the open shortcut
 * beside it as a form with its audience. Saving writes the whole bar, as before; a change elsewhere is a conflict.
 */
export default function NavigationScreen(props: NavigationScreenProps) {
  const locale = useLocale();
  const t = () => railAdminMessages.resolve([locale()]).t;
  const toast = useToast();
  const n = () => adminToasts.resolve([locale()]).t;
  const [state, setState] = createSignal(props.initial);
  const busy = () => writeMutation.loading();
  const [error, setError] = createSignal<string | null>(null);
  const cacheBusy = () => clearCacheMutation.loading();
  const opened = () =>
    props.open && props.open !== "new" ? props.initial.entries.find((entry) => entry.shortcut.id === props.open) : undefined;
  const blank = (): RailAdminEntry => ({
    shortcut: { id: crypto.randomUUID(), kind: "link", title: "", href: "", icon: "ti ti-link" },
    access: [everyoneAccess()],
  });
  const start = opened() ?? (props.open === "new" ? blank() : undefined);
  const [entry, setEntry] = createSignal<RailAdminEntry | undefined>(start ? structuredClone(start) : undefined);
  const [restricted, setRestricted] = createSignal(
    start ? !start.access.some((access) => access.principal.type === "authenticated") : false,
  );
  const authenticated = start?.access.find((access) => access.principal.type === "authenticated") ?? everyoneAccess();
  const index = () => state().entries.findIndex((item) => item.shortcut.id === entry()?.shortcut.id);

  /** The sign the shortcut shows in the app bar: the app's icon, or the link's own. */

  const label = (shortcut: RailShortcut) =>
    shortcut.kind === "app" ? (props.apps.find((app) => app.id === shortcut.appId)?.label ?? t().unavailable) : shortcut.title;
  const audience = (row: RailAdminEntry) =>
    row.access.some((access) => access.principal.type === "authenticated")
      ? t().everyone
      : row.access.length
        ? t().selected({ count: row.access.length })
        : t().nobody;

  const effective = (): RailAdminEntry | undefined => {
    const current = entry();
    if (!current) return undefined;
    return {
      ...current,
      access: restricted() ? current.access.filter((access) => access.principal.type !== "authenticated") : [authenticated],
    };
  };
  const candidate = (): RailAdminState => {
    const current = effective();
    if (!current) return state();
    const exists = state().entries.some((item) => item.shortcut.id === current.shortcut.id);
    return {
      ...state(),
      entries: exists
        ? state().entries.map((item) => (item.shortcut.id === current.shortcut.id ? current : item))
        : [...state().entries, current],
    };
  };
  const valid = () => RailAdminInputSchema.safeParse(candidate()).success;

  /** Writes the bar; `leave` returns to the list afterwards. */
  const writeMutation = mutation.create({
    mutation: async ([next, leave]: [next: RailAdminState, leave: boolean], { abortSignal }) => {
      setError(null);
      try {
        setState(await persist(next, t(), abortSignal));
        if (leave) return leavePage(() => navigateTo(NAVIGATION_PATH));
      } catch (failure) {
        if (abortSignal.aborted) throw failure;
        setError(failure instanceof Error ? failure.message : t().error);
        throw failure;
      }
    },
  });
  const write = async (next: RailAdminState, leave: boolean) => writeMutation.mutate([next, leave]);
  const move = (offset: number) => {
    const entries = [...state().entries];
    const [item] = entries.splice(index(), 1);
    if (!item) return;
    entries.splice(index() + offset, 0, item);
    void write({ ...state(), entries }, false);
  };
  const remove = async () => {
    const current = entry();
    // k2b-ui gap: a destructive question asks with a red button once #4275 lands (danger: true).
    if (!current || !(await Dialog.confirm({ title: t().deleteConfirm, confirm: t().remove }))) return;
    await write({ ...state(), entries: state().entries.filter((item) => item.shortcut.id !== current.shortcut.id) }, true);
  };
  const clearCacheMutation = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      const response = await coreClient.admin.core.rail.cache.$delete({}, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(n().cacheNotCleared);
      toast(n().cacheCleared, { status: "ok" });
    },
    onError: (_error, _context, run) => toast(n().cacheNotCleared, { status: "bad", retry: () => void run.retry() }),
  });
  const clearCache = async () => clearCacheMutation.mutate();
  const update = (shortcut: RailShortcut) => setEntry((current) => (current ? { ...current, shortcut } : current));
  const link = () => {
    const shortcut = entry()?.shortcut;
    return shortcut?.kind === "link" ? shortcut : undefined;
  };
  const appId = () => {
    const shortcut = entry()?.shortcut;
    return shortcut?.kind === "app" ? shortcut.appId : undefined;
  };
  const updateLink = (changes: Partial<Extract<RailShortcut, { kind: "link" }>>) => {
    const current = link();
    if (current) update({ ...current, ...changes });
  };
  const newAction = { label: t().newShortcut, icon: "plus", href: `${NAVIGATION_PATH}?shortcut=new` };

  return (
    <AdminWorkspace
      nav={props.nav}
      // a detail column only while something is open: no empty half (identity rule 5)
      detail={entry() ? 460 : undefined}
      detailEmpty={{ icon: "layout-sidebar", text: t().noneOpen }}
      // on the phone the main action floats over the list only; an open entry is a page of its own without it
      primary={entry() ? undefined : newAction}
    >
      <Pane.Split>
        <Pane
          label={t().title}
          // no head row of actions alone: the deed ends the list's title row; on the phone it floats
          // the bar's cache follows every change by itself, so clearing it by hand is a rare deed behind "…"
          head={
            <Bar
              end={
                <>
                  <Menu items={[{ label: t().clearCache, icon: "eraser", disabled: cacheBusy(), onClick: () => void clearCache() }]} />
                  <Button variant="primary" icon="plus" label={t().newShortcut} href={newAction.href} floats />
                </>
              }
            />
          }
          // the list keeps its ideal width beside an open entry and takes the room while none is open (identity rule 5)
          width={entry() ? { min: 420, default: 640 } : undefined}
          scrollKey="admin-navigation"
          status={<StatusRow lead={t().shortcuts({ count: state().entries.length })} />}
        >
          <Table
            label={t().title}
            rows={state().entries}
            rowKey={(row) => row.shortcut.id}
            current={props.open ?? undefined}
            open={(row) => ({ href: `${NAVIGATION_PATH}?shortcut=${row.shortcut.id}` })}
            empty={{ icon: "layout-sidebar", text: t().empty, action: newAction }}
            phone={(row) => ({ lines: [label(row.shortcut), audience(row)] })}
            columns={[
              {
                title: t().name,
                width: { min: 200, default: 260 },
                // one line per row (identity rule 4) with the shortcut's own sign; the address is in the open shortcut
                // slot for #4208 (DP): Column mark with the shortcut's own sign (symbol)
                cell: (row) => label(row.shortcut),
              },
              {
                title: t().type,
                width: { min: 90, default: 110 },
                drop: true,
                cell: (row) => (row.shortcut.kind === "app" ? t().app : t().link),
              },
              { title: t().audience, cell: audience },
            ]}
          />
        </Pane>
        {entry() ? (
          <Pane
            detail
            label={opened() ? t().edit : t().newShortcut}
            back={{ label: t().title, href: NAVIGATION_PATH }}
            head={
              <Bar
                start={<Text type="body">{opened() ? label(opened()!.shortcut) : t().newShortcut}</Text>}
                end={<Button variant="ghost" icon="x" closes label={t().close} href={NAVIGATION_PATH} />}
              />
            }
          >
            <Show when={error()}>{(text) => <Notice tone="bad">{text()}</Notice>}</Show>
            <Field name="kind" label={t().type}>
              <Choice
                name="kind"
                value={entry()?.shortcut.kind}
                disabled={busy()}
                options={[
                  { value: "app", label: t().app },
                  { value: "link", label: t().link },
                ]}
                onChange={(kind) => {
                  const current = entry();
                  if (!current || kind === current.shortcut.kind) return;
                  if (kind === "app") update({ id: current.shortcut.id, kind, appId: props.apps[0]?.id ?? "" });
                  if (kind === "link") update({ id: current.shortcut.id, kind, title: "", href: "", icon: "ti ti-link" });
                }}
              />
            </Field>
            <Show
              when={entry()?.shortcut.kind === "app"}
              fallback={
                <>
                  <Field name="title" label={t().name}>
                    <Input value={link()?.title ?? ""} disabled={busy()} onInput={(title) => updateLink({ title })} />
                  </Field>
                  <Field name="href" label={t().url} hint={t().urlHint}>
                    <Input type="url" value={link()?.href ?? ""} disabled={busy()} onInput={(href) => updateLink({ href })} />
                  </Field>
                  <Field name="icon" label={t().icon}>
                    {/* k2b-ui gap: no icon picker in v2; the v1 picker stands in. */}
                    <IconInput
                      aria-label={t().icon}
                      value={() => link()?.icon ?? "ti ti-link"}
                      clearable={false}
                      onValueChange={(value) => updateLink({ icon: value ?? "ti ti-link" })}
                    />
                  </Field>
                </>
              }
            >
              <Field name="app" label={t().app}>
                <Select
                  placeholder={t().chooseApp}
                  options={props.apps.map((app) => ({ value: app.id, label: app.label }))}
                  value={appId()}
                  onChange={(appId) => {
                    const current = entry();
                    if (current && appId) update({ id: current.shortcut.id, kind: "app", appId });
                  }}
                />
              </Field>
            </Show>
            <Check switch label={t().restrictAudience} checked={restricted()} disabled={busy()} onChange={setRestricted} />
            <Text type="meta" muted>
              {restricted() ? t().audienceHint : t().restrictAudienceHint}
            </Text>
            <Show when={restricted()}>
              {/* Inline (rule inline-access-editors): it picks the shortcut's audience inside its own form and saves with
                  that form's Save. */}
              <PermissionEditor
                initialEntries={entry()?.access.filter((access) => access.principal.type !== "authenticated") ?? []}
                canEdit={!busy()}
                allowPublic={false}
                allowAuthenticated={false}
                allowServiceAccounts={false}
                allowedLevels={[{ level: "read", label: t().show }]}
                grantAccess={async (principal, permission, display) => {
                  const access = RailAccessSchema.parse({
                    id: crypto.randomUUID(),
                    principal,
                    permission,
                    createdAt: new Date().toISOString(),
                    displayName: display?.displayName,
                  });
                  setEntry((current) => (current ? { ...current, access: [...current.access, access] } : current));
                  return access;
                }}
                updateAccess={async () => {
                  /* The only offered level is read. */
                }}
                revokeAccess={async (id) => {
                  setEntry((current) => (current ? { ...current, access: current.access.filter((access) => access.id !== id) } : current));
                }}
              />
            </Show>
            <Show when={!valid()}>
              <Notice tone="warn">{t().invalid}</Notice>
            </Show>
            <Bar
              start={
                <Show when={opened()}>
                  <Button variant="text" icon="arrow-up" label={t().up} disabled={busy() || index() <= 0} onClick={() => move(-1)} />
                  <Button
                    variant="text"
                    icon="arrow-down"
                    label={t().down}
                    disabled={busy() || index() === state().entries.length - 1}
                    onClick={() => move(1)}
                  />
                  <Button variant="text" icon="trash" disabled={busy()} onClick={() => void remove()}>
                    {t().remove}
                  </Button>
                </Show>
              }
              end={
                <>
                  <Button href={NAVIGATION_PATH} disabled={busy()}>
                    {t().cancel}
                  </Button>
                  <Button disabled={!valid()} mutation={writeMutation} failed={false} action={() => void write(candidate(), true)}>
                    {t().save}
                  </Button>
                </>
              }
            />
          </Pane>
        ) : undefined}
      </Pane.Split>
    </AdminWorkspace>
  );
}
