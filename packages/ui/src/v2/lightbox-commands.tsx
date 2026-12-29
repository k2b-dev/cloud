import { createMemo, type JSX, onCleanup, Show } from "solid-js";
import { Button } from "./button";
import type { LightboxItem } from "./lightbox";
import { useLightboxMessages } from "./lightbox-frame-messages";
import { useKeyTips } from "./lightbox-keys";
import type { PdfControls } from "./lightbox-pdf";
import { tabler } from "./lightbox-sign";
import { Menu, type MenuEntry } from "./menu";

const DATA = /^data:/i;
/** A picture, video or sound in a data address. The type has no "+", so an SVG is none of them. */
const MEDIA_DATA = /^data:((?:image|video|audio)\/[\w.-]+);base64,/i;
/**
 * Whether a tab may show the address. A copy of the bytes (`data:`, `blob:`) runs with the rights of the page, so only
 * a type that brings no scripts opens; for any other address its server decides.
 */
const opens = (address: string, item: LightboxItem) =>
  DATA.test(address)
    ? MEDIA_DATA.test(address)
    : !/^blob:/i.test(address) || /^(?:image|video|audio)\/[\w.-]+$/i.test(item.file?.mediaType ?? "");
export const bytesOf = (base64: string) => {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let n = 0; n < text.length; n++) bytes[n] = text.charCodeAt(n);
  return bytes;
};

type Options = {
  /** The shown file; none while its commands have no place, as over a photograph in a touch workspace. */
  item: () => LightboxItem | undefined;
  /** What a new tab can show of it: pages, or a picture, video or sound that brings no scripts. */
  tab: () => "pages" | "media" | undefined;
  /** The address of the shown picture, video or audio file. */
  source: () => string | undefined;
  pdf: () => PdfControls | undefined;
  pages: () => number;
  /** Prints the file; `undefined` for a file that has no print, `ready` once it can. */
  print: () => { ready: boolean; run: () => void } | undefined;
  /** Why the last command did not work; "" takes the message away. */
  onProblem: (problem: string) => void;
};

/** What a person can do with the shown file. */
export const createCommands = (options: Options) => {
  const t = useLightboxMessages();
  const { command } = useKeyTips();
  const { item, pdf } = options;
  const downloadable = () => Boolean(item()?.downloadUrl || item()?.onDownload);
  const download = () => {
    const current = item();
    if (!current?.downloadUrl) return current?.onDownload?.();
    const link = document.createElement("a");
    link.href = current.downloadUrl;
    link.download = "";
    link.click();
  };
  /** The item's own way to a new tab, which takes the place of the viewer's. */
  const ownTab = () => item()?.actions?.find((action) => tabler(action.icon) === "external-link");
  /** Browsers open no data address in a tab, so its bytes get an address of their own until the viewer closes. */
  const copies = new Map<string, string>();
  onCleanup(() => {
    for (const copy of copies.values()) URL.revokeObjectURL(copy);
  });
  const tabAddress = (address: string, current: LightboxItem) => {
    if (!opens(address, current)) throw new Error("No tab for this type");
    const type = MEDIA_DATA.exec(address)?.[1];
    if (!type) return address;
    const copy = copies.get(address) ?? URL.createObjectURL(new Blob([bytesOf(address.slice(address.indexOf(",") + 1))], { type }));
    copies.set(address, copy);
    return copy;
  };
  const openTab = async (current: LightboxItem, address: string) => {
    const { src } = current;
    let tab: Window | null = null;
    options.onProblem("");
    try {
      // bytes the page holds stay valid, and so does an address the item names itself
      if (typeof src !== "function" || /^(?:data|blob):/i.test(address)) {
        window.open(tabAddress(address, current), "_blank", "noopener");
        return;
      }
      // A resolved address may have run out since the file opened, so the tab asks for a new one. It opens with the
      // press, before the address is there, because a browser blocks a tab that opens later.
      tab = window.open("", "_blank");
      if (!tab) return options.onProblem(t().tabBlocked);
      tab.opener = null;
      tab.location.replace(tabAddress(await src(new AbortController().signal), current));
    } catch {
      tab?.close();
      if (item() === current) options.onProblem(t().tabFailed);
    }
  };
  const newTab = (): { label: string; run?: () => void } | undefined => {
    const own = ownTab();
    if (own) return { label: own.label, run: () => own.onClick() };
    const current = item();
    if (!current || current.newTab === false) return;
    const address = options.source();
    if (options.tab() === "pages")
      return { label: t().newTab, run: pdf()?.open ?? (address ? () => window.open(address, "_blank", "noopener") : undefined) };
    if (!options.tab() || (typeof current.src === "string" && !opens(current.src, current))) return;
    return { label: t().newTab, run: address && opens(address, current) ? () => void openTab(current, address) : undefined };
  };
  /** Every command with its words. `beside` leaves out what has a button beside the menu, and adds what has none there. */
  const more = (beside: boolean): MenuEntry[] => {
    const current = item();
    if (!current) return [];
    const own = ownTab();
    const tab = newTab();
    const document = pdf();
    const print = options.print();
    const { open } = current;
    const deeds = (danger: boolean) =>
      (current.actions ?? [])
        .filter((action) => Boolean(action.danger) === danger)
        .map((action) => ({ label: action.label, icon: tabler(action.icon), danger, onClick: () => action.onClick() }));
    return [
      ...(open ? [{ label: open.label ?? t().open, icon: "file-arrow-right", onClick: () => open.onOpen() }] : []),
      ...deeds(false),
      ...(downloadable() && !beside ? [{ label: t().download, icon: "download", onClick: download }] : []),
      ...(tab?.run && !own ? [{ label: tab.label, icon: "external-link", onClick: tab.run }] : []),
      ...(print?.ready && beside ? [{ label: t().print, icon: "printer", keys: command("P"), onClick: print.run }] : []),
      ...(document
        ? [
            "separator" as const,
            { label: t().first, icon: "arrow-bar-to-up", onClick: () => document.jump(0) },
            { label: t().last, icon: "arrow-bar-to-down", onClick: () => document.jump(options.pages() - 1) },
          ]
        : []),
      // what destroys stands last, after a line of the menu
      ...deeds(true),
    ];
  };
  return { downloadable, download, newTab, more, print: options.print };
};

/**
 * The commands of the shown file. Beside a floating bar stand only the search and the download, and "…" has the others;
 * a flat head has a button for each, and folds those it has no room for into "…" as well.
 */
export const LightboxCommands = (props: {
  commands: ReturnType<typeof createCommands>;
  item: LightboxItem | undefined;
  floating: boolean;
  /** The search in a file with pages, once it is drawn; `undefined` for a file without a text to search. */
  search?: { run?: () => void };
  /** More entries before the others in "…", such as the view on a phone. */
  before: readonly MenuEntry[];
  /** The place of "…" is there while the file loads. */
  menu: boolean;
  /** The way from a page over the whole window, and back. */
  resize?: JSX.Element;
}): JSX.Element => {
  const t = useLightboxMessages();
  const { tip, command } = useKeyTips();
  const { downloadable, download, newTab } = props.commands;
  const entries = createMemo(() => [...props.before, ...props.commands.more(props.floating)]);
  return (
    <>
      <Show when={props.search}>
        {(search) => (
          <Button
            variant="ghost"
            icon="search"
            label={t().search}
            tip={tip(t().search, command("F"))}
            disabled={!search().run}
            onClick={() => search().run?.()}
          />
        )}
      </Show>
      <Show when={!props.floating}>
        <Show when={props.item?.open}>
          {(open) => (
            <span class="k2-lightbox-open">
              <Button variant="ghost" icon="file-arrow-right" label={open().label ?? t().open} onClick={() => open().onOpen()} />
            </span>
          )}
        </Show>
        <Show when={newTab()}>
          {(tab) => (
            <span class="k2-lightbox-tab">
              <Button variant="ghost" icon="external-link" label={tab().label} disabled={!tab().run} onClick={() => tab().run?.()} />
            </span>
          )}
        </Show>
        {props.resize}
        <Show when={props.commands.print()}>
          {(print) => (
            <Button
              variant="ghost"
              icon="printer"
              label={t().print}
              tip={tip(t().print, command("P"))}
              disabled={!print().ready}
              onClick={() => print().run()}
            />
          )}
        </Show>
      </Show>
      <Show when={downloadable()}>
        <span class="k2-lightbox-download">
          <Show
            when={props.item?.downloadUrl}
            fallback={<Button variant="ghost" icon="download" label={t().download} onClick={download} />}
          >
            {(url) => <Button variant="ghost" icon="download" label={t().download} href={url()} download />}
          </Show>
        </span>
      </Show>
      <Show when={entries().length > 0 || props.menu}>
        <Menu items={entries()} disabled={entries().length === 0} />
      </Show>
    </>
  );
};
