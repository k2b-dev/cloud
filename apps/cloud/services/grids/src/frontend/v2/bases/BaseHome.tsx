import { openPanel } from "@k2b/cloud/browser/panel";
import { replaceUrl, swapPage } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { Dialog, type MenuEntry, useLocale, useToast } from "@k2b/ui/v2";
import { createSignal, onMount } from "solid-js";
import GridsV2Frame, { OVERVIEW } from "../_frame/GridsV2Frame";
import type { BaseCode } from "../model";
import { GRIDS_BASE, v2Paths } from "../paths";
import type { ImportAsked } from "../transfer/ImportFlow";
import { type BaseLink, type BaseView, basesApi } from "./api";
import BaseHomePane from "./BaseHomePane";
import type { NewBaseAsked } from "./CreateBaseDialog";
import CreateTableDialog from "./CreateTableDialog";
import { frameBase } from "./frame-base";
import { basesMessages } from "./messages";

export type BaseHomeProps = {
  base: BaseView;
  bases: readonly BaseLink[];
  /** People, groups and accounts with a grant of their own: the meta line's members. */
  members: number | null;
  /** The moment the server rendered, so relative times read the same in the first HTML and in the browser. */
  now: string;
  /** The viewer's time zone, for "vor 12 Min." and "gestern". */
  timeZone: string;
  /** The Cloud assistant that writes code, for "Seite oder Automation mit …"; none when no panel offers it. */
  assistant?: { provider: string; label: string };
  /**
   * What the address asks for (`?new=`, the sidebar's "Neu"): a table opens its dialog with the page, a page asks the
   * assistant that writes code.
   */
  create?: "table" | "page";
  /** The address asks for a new base (`?new=base`, the switcher's "Neue Base"): its dialog opens with the page. */
  newBase?: NewBaseAsked;
  /** The address names an import (`?import=<id>`, from "Aus einer Datei"): its dialog opens with the page. */
  importing?: ImportAsked;
  liveCursor?: string;
  since?: string;
  /** The base's Code for the sidebar (`startBaseCode`); absent when the person does not see it. */
  code?: BaseCode;
};

/**
 * The base frame keeps its overview current while the base changes.
 * "Neu" makes a table, or asks the assistant for a page or an automation.
 */
export default function BaseHome(props: BaseHomeProps) {
  const [base, setBase] = createSignal(props.base);
  const locale = useLocale();
  const t = () => basesMessages.resolve([locale()]).t;
  const manages = () => base().permission === "admin";
  const [creating, setCreating] = createSignal(props.create === "table" && manages());
  /** The address asked once: what it asked for is under way, so a reload or Back does not ask again. */
  const asked = () => {
    const url = new URL(location.href);
    if (url.searchParams.get("new") !== props.create) return;
    url.searchParams.delete("new");
    replaceUrl(`${url.pathname}${url.search}${url.hash}`);
  };
  // the address asks for the dialog only while it is open: closed, a reload no longer opens it
  const keepCreating = (open: boolean) => {
    setCreating(open);
    if (!open) asked();
  };

  // a page or an automation is written with the assistant; where no panel takes the question (no assistant writes code,
  // or the shell offers no panel here), the base's Code page says how to start
  const ask = () => {
    if (!props.assistant || !openPanel(props.assistant.provider)) void swapPage(v2Paths.automations(base().id));
  };
  // what "Neu" makes: a table, and with an assistant that writes code a page or an automation
  const create = (): MenuEntry[] => [
    { label: t().table, icon: "table", onClick: () => setCreating(true) },
    ...(props.assistant
      ? ([
          "separator",
          {
            label: t().withAssistant({ name: props.assistant.label }),
            icon: "sparkles",
            accent: "violet",
            description: t().assistantHint({ name: props.assistant.label, base: base().name }),
            onClick: ask,
          },
        ] satisfies MenuEntry[])
      : []),
  ];
  const toast = useToast();
  onMount(() => {
    if (props.create === undefined || creating()) return;
    asked();
    if (manages()) ask();
    else toast(t().needsManage, { status: "bad" });
  });
  // the base to the trash, as its settings do it; an administrator can restore it from there
  const remove = mutation.create({
    onBefore: async (_intent: void, { cancel }) => {
      if (
        !(await Dialog.confirm({
          title: t().deleteQuestion({ base: base().name }),
          description: t().deleteDetail,
          confirm: t().delete,
          danger: true,
        }))
      )
        return cancel();
    },
    mutation: async () => {
      await basesApi.remove(base().id, { failed: t().deleteFailed, needsManage: t().needsManage });
    },
    onSuccess: () => {
      void swapPage(GRIDS_BASE);
    },
    onError: (failure) => toast(failure.message, { status: "bad" }),
  });
  // the base's "…": in its head on a wide screen, beside the search of the shell's bar on the phone; its trash stands
  // at the foot of the navigation
  const baseMenu = () => ({
    label: t().moreActions,
    items: [
      { label: t().settings, icon: "settings", href: v2Paths.settings(base().id) },
      { label: t().access, icon: "lock-access", href: v2Paths.settings(base().id, "zugriff") },
      ...(manages()
        ? [
            {
              label: t().toTrash,
              icon: "trash",
              danger: true,
              disabled: remove.status() === "pending" || remove.loading(),
              onClick: () => void remove.mutate(),
            },
          ]
        : []),
    ],
  });
  // an empty base has its own "Tabelle" in the middle, the page's one main action
  const creates = () => manages() && base().tables.length > 0;

  return (
    <GridsV2Frame
      base={frameBase(base(), t().tables, props.code)}
      bases={props.bases}
      newBase={props.newBase}
      importing={props.importing}
      live={
        props.liveCursor === undefined
          ? undefined
          : {
              cursor: props.liveCursor,
              refresh: async (signal) => {
                setBase(
                  await basesApi.read(base().id, { failed: t().baseChanged, needsManage: t().needsManage }, { since: props.since, signal }),
                );
              },
            }
      }
      current={OVERVIEW}
      menu={baseMenu()}
      // on the phone "Neu" floats with the same entries as in the head
      primary={creates() ? { label: t().newAction, icon: "plus", items: create() } : undefined}
    >
      <BaseHomePane
        base={base()}
        members={props.members}
        now={props.now}
        timeZone={props.timeZone}
        create={creates() ? create() : undefined}
        menu={baseMenu()}
        removing={remove.loading()}
        onFirstTable={() => setCreating(true)}
      />
      <CreateTableDialog base={base()} open={creating()} onOpenChange={keepCreating} />
    </GridsV2Frame>
  );
}
