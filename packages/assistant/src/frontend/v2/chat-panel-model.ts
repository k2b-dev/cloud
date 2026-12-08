import type { AiConversationSource, AiFileStat } from "@k2b/cloud/ai";
import type { AssistantChatContextSnapshot } from "../../chat-context";
import { aiWakeupWhen } from "../../wakeup-when";
import { type ContextBoxJump, type ContextBoxOpen, contextBoxResultRow, contextBoxWhen } from "../chat-context-box";
import { fileKind } from "../chat-sidebar-model";
import type { ChatPanelText } from "./chat-panel-messages";

/**
 * What the chat's side panel shows, from the chat's snapshot (approved mockup cloud-dev/v2-assistant-panel-tabs,
 * variant B "Lebendiger Arbeitsbereich"): the tabs Now · Files · Code · Alarms · Sources, each only while it has
 * something, and no panel at all while none has. Pure, so the server's first frame and the island agree.
 */

export type ChatPanelTabId = "live" | "files" | "code" | "alarms" | "sources";
export type ChatPanelTab = { id: ChatPanelTabId; label: string; count?: number };
export type FileKindName = ReturnType<typeof fileKind>;

/** One row of the panel: a mark, a name and one line under it; a click opens it. */
export type ChatPanelRow = {
  key: string;
  icon: string;
  /** Colours the mark by what it is (a PDF red …); without one it takes Gustav's colour. */
  kind?: FileKindName;
  title: string;
  meta: string;
  /** The line says something went wrong (a missed alarm). */
  bad?: boolean;
  tooltip?: string;
  open: ContextBoxOpen;
  /** The one action shown while pointing at the row. */
  act?:
    | { kind: "jump"; target: ContextBoxJump; label: string; icon: string }
    | { kind: "download"; path: string; name: string; label: string; icon: string }
    | { kind: "href"; href: string; label: string; icon: string };
  /** What always stands at the row's end: a time, or the one way out of a missed alarm. */
  end?: { kind: "text"; text: string } | { kind: "catch-up"; id: string; label: string };
  /** A file that unfolds under its row in Now, as a preview with "Open large" and "Download" (mockup: Einträge aufklappen). */
  unfold?: ChatPanelUnfold;
};

/**
 * The file a row unfolds: a view is drawn as in the chat, an image as itself, a mail (a draft Gustav wrote) as a mail,
 * anything else in the file viewer.
 */
export type ChatPanelUnfold = { path: string; name: string; view: boolean; image: boolean; mail: boolean };

const isMail = (mediaType: string, path: string) => mediaType === "message/rfc822" || /\.eml$/i.test(path);

export type ChatPanelGroup = { key: string; label: string; rows: ChatPanelRow[] };
export type ChatPanelTile = { key: string; path: string; name: string; size: string; kind: FileKindName; title: string };

export type ChatPanelModel = {
  tabs: ChatPanelTab[];
  /** What the folded panel's button and the phone's button count: results, files, Code and alarms. */
  count: number;
  live: { groups: ChatPanelGroup[]; more: number };
  files: {
    tiles: ChatPanelTile[];
    /** Files beyond the tiles the panel draws: "Show all" opens the chat's overview. */
    more: number;
    working: { count: number; rows: ChatPanelRow[]; used: string; max: string; percent: number } | null;
  };
  alarms: ChatPanelRow[];
  sources: { cloud: ChatPanelRow[]; web: ChatPanelRow[]; more: number };
};

/** Results "Now" lists before "Show all"; the overview holds every one. */
export const PANEL_LIVE_RESULTS = 10;
/** File tiles the panel draws before "Show all" (the snapshot carries up to 500). */
export const PANEL_FILE_TILES = 60;
/** Files "Now" names as the person's own, as in the mockup. */
const SHARED_ROWS = 2;
/** Alarms "Next" names, as in the mockup. */
const NEXT_ROWS = 2;

const kindIcon: Record<FileKindName, string> = {
  html: "ti ti-file-type-html",
  image: "ti ti-photo",
  table: "ti ti-file-spreadsheet",
  pdf: "ti ti-file-type-pdf",
  script: "ti ti-file-code",
  text: "ti ti-file-text",
  other: "ti ti-file",
};

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const sign = (icon: string, fallback: string) => (icon.startsWith("ti ") ? icon : icon ? `ti ti-${icon}` : fallback);
const newestFirst = <T>(items: readonly T[], at: (item: T) => string, key: (item: T) => string) =>
  items.toSorted((a, b) => Date.parse(at(b)) - Date.parse(at(a)) || key(a).localeCompare(key(b)));

/** Cloud items a tool read; Gustav's own results and apps are named under Now. */
const readable = (source: AiConversationSource) => !["assistant.artifact", "assistant.app"].includes(source.ref?.type ?? "");

const host = (href: string | null) => {
  if (!href) return "";
  try {
    return new URL(href).hostname.replace(/^www\./u, "");
  } catch {
    return "";
  }
};

export type ChatPanelInput = {
  locale: string;
  formatSize: (bytes: number) => string;
  t: ChatPanelText;
  /** The words of a result's view kind and a file's origin, shared with the rest of the chat. */
  fromYou: string;
  fromGustav: string;
  /** The chat's Project, or the line for its context (Skills, memories, secrets) when it has none. */
  project: { name: string; icon: string; meta: string } | null;
  context: { meta: string } | null;
  /**
   * What a turn did, in the words of its work line ("1 Datei abgelegt, Dateien gelesen"), for the head of its results
   * under Now; null where the chat's loaded messages do not hold that turn, which leaves its time alone.
   */
  turnLabel?: (turnId: string) => string | null;
};

const fileRow = (file: AiFileStat, input: ChatPanelInput, meta: string): ChatPanelRow => {
  const kind = fileKind(file.mediaType, file.path);
  const name = fileName(file.path);
  return {
    key: `file:${file.path}`,
    icon: kindIcon[kind],
    kind,
    title: name,
    meta,
    tooltip: file.path,
    open: { kind: "file", path: file.path, title: name },
    act: { kind: "download", path: file.path, name, label: input.t.download, icon: "ti ti-download" },
    unfold: { path: file.path, name, view: false, image: kind === "image", mail: isMail(file.mediaType, file.path) },
  };
};

const alarmRows = (snapshot: AssistantChatContextSnapshot, input: ChatPanelInput): ChatPanelRow[] =>
  (snapshot.wakeups?.items ?? [])
    .filter((wakeup) => wakeup.status === "active" || wakeup.status === "missed" || wakeup.status === "expired")
    .map((wakeup) => {
      const when = aiWakeupWhen(wakeup, { locale: input.locale, timeZone: snapshot.timeZone, now: snapshot.now });
      const short = aiWakeupWhen(wakeup, { locale: input.locale, timeZone: snapshot.timeZone, now: snapshot.now, short: true });
      const missed = wakeup.status === "missed";
      const expired = wakeup.status === "expired";
      return {
        key: `wakeup:${wakeup.id}`,
        icon: wakeup.cron ? "ti ti-repeat" : "ti ti-alarm",
        title: wakeup.note,
        meta: missed
          ? input.t.missed({ when })
          : expired
            ? input.t.expired({ when })
            : wakeup.cron
              ? input.t.alarmRepeats
              : input.t.alarmOnce,
        bad: missed || expired,
        tooltip: `${wakeup.note} · ${when}`,
        open: { kind: "wakeup", id: wakeup.id },
        end: missed ? { kind: "catch-up", id: wakeup.id, label: input.t.catchUp } : expired ? undefined : { kind: "text", text: short },
      } satisfies ChatPanelRow;
    });

const sourceRow = (source: AiConversationSource, input: ChatPanelInput): ChatPanelRow => {
  const jump: ContextBoxJump | null =
    source.sourceMessageSeq === null ? null : { messageSeq: source.sourceMessageSeq, callId: source.sourceCallId };
  const meta = source.kind === "web" ? host(source.href) || (source.context ?? "") : (source.context ?? source.preview ?? "");
  return {
    key: `source:${source.kind}:${source.key}`,
    icon: sign(source.icon, source.kind === "resource" ? "ti ti-file" : source.kind === "web" ? "ti ti-world" : "ti ti-search"),
    title: source.title,
    meta,
    tooltip: source.href ?? source.title,
    open: source.href ? { kind: "href", href: source.href } : jump ? { kind: "jump", target: jump } : { kind: "none" },
    ...(source.href ? { act: { kind: "href" as const, href: source.href, label: input.t.openInApp, icon: "ti ti-external-link" } } : {}),
  };
};

export const buildChatPanel = (snapshot: AssistantChatContextSnapshot, input: ChatPanelInput): ChatPanelModel => {
  const t = input.t;
  const when = (iso: string) => contextBoxWhen(iso, snapshot.now, snapshot.timeZone, input.locale);
  const files = newestFirst(
    snapshot.files,
    (file) => file.updatedAt,
    (file) => file.path,
  );
  const alarms = alarmRows(snapshot, input);
  const sources = snapshot.sources.filter(readable);

  // Now: what needs the person, the newest results by the turn that delivered them, the person's own files, the next
  // alarms, and the chat's Project.
  const results = newestFirst(
    snapshot.results,
    (result) => result.deliveredAt,
    (result) => result.key,
  );
  const shownResults = results.slice(0, PANEL_LIVE_RESULTS);
  const turns: ChatPanelGroup[] = [];
  for (const result of shownResults) {
    const turn = result.turnId ?? `result:${result.key}`;
    const row = contextBoxResultRow(result, {
      now: snapshot.now,
      timeZone: snapshot.timeZone,
      ...input,
      copy: { showInChat: t.showInChat },
    });
    // Every result can be shown where it came from in the chat (mockup: "Im Chat zeigen" while pointing).
    const jump: ContextBoxJump | null =
      result.messageSeq === null
        ? null
        : { messageSeq: result.messageSeq, callId: result.callId, presentationId: result.presentationId ?? null };
    // A file of a known kind takes its kind's sign and colour; anything else (a mail draft) the sign its result names.
    const kind = result.file && !result.view ? fileKind(result.file.mediaType, result.file.path) : null;
    const panelRow: ChatPanelRow = {
      key: row.key,
      icon: kind && kind !== "other" ? row.icon : sign(result.view ? row.icon : result.icon, "ti ti-sparkles"),
      ...(kind && kind !== "other" ? { kind } : {}),
      title: row.title,
      // What the result is in Gustav's words ("Mail-Entwurf, noch nicht gesendet"); its time heads the group.
      meta: result.description ?? row.trailing,
      tooltip: row.tooltip,
      open: row.open,
      ...(jump ? { act: { kind: "jump" as const, target: jump, label: t.showInChat, icon: "ti ti-message-2" } } : {}),
      ...(result.file
        ? {
            unfold: {
              path: result.file.path,
              name: fileName(result.file.path),
              view: !!result.view,
              image: kind === "image",
              mail: isMail(result.file.mediaType, result.file.path),
            },
          }
        : {}),
    };
    const group = turns.find((entry) => entry.key === `turn:${turn}`);
    if (group) group.rows.push(panelRow);
    else {
      // The mockup's "09:41 · Rechnung geprüft": the delivery's time and what the turn did.
      const did = result.turnId ? input.turnLabel?.(result.turnId) : null;
      turns.push({ key: `turn:${turn}`, label: did ? `${when(result.deliveredAt)} · ${did}` : when(result.deliveredAt), rows: [panelRow] });
    }
  }
  const shared = files.filter((file) => file.origin === "user").slice(0, SHARED_ROWS);
  const attention = alarms.filter((row) => row.end?.kind === "catch-up");
  const next = alarms.filter((row) => row.end?.kind === "text").slice(0, NEXT_ROWS);
  const live: ChatPanelGroup[] = [
    ...(attention.length ? [{ key: "attention", label: t.needsYou, rows: attention }] : []),
    ...turns,
    ...(shared.length
      ? [
          {
            key: "shared",
            label: `${when(shared[0]!.updatedAt)} · ${t.sharedByYou}`,
            rows: shared.map((file) => fileRow(file, input, `${input.fromYou} · ${input.formatSize(file.size)}`)),
          },
        ]
      : []),
    ...(next.length ? [{ key: "next", label: t.next, rows: next }] : []),
  ];
  // As in the mockup, Now shows while the chat has a result, a file or an alarm (Code joins once the snapshot carries it).
  const liveHas = snapshot.results.length > 0 || files.length > 0 || alarms.length > 0;
  if (liveHas && (input.project || input.context)) {
    const project = input.project;
    live.push({
      key: "context",
      label: project ? t.project : t.context,
      rows: [
        {
          key: "context",
          icon: project ? sign(project.icon, "ti ti-folder") : "ti ti-adjustments",
          title: project?.name ?? t.context,
          meta: project?.meta ?? input.context?.meta ?? "",
          open: { kind: "none" },
        },
      ],
    });
  }

  // Files: every file of the chat as a page, Gustav's working files folded under them.
  const workingRows: ChatPanelRow[] = [
    ...snapshot.working.groups.map((group) => ({
      key: `working:${group.folder ?? ""}`,
      icon: "ti ti-folder",
      title: group.folder ?? "temp",
      meta: input.formatSize(group.bytes),
      open: { kind: "none" } as const,
    })),
    ...snapshot.working.looseFiles.map((file): ChatPanelRow => {
      const { kind: _kind, ...row } = fileRow(file, input, input.formatSize(file.size));
      return { ...row, icon: "ti ti-file-code" };
    }),
  ];
  const storage = snapshot.storage;
  const fileCount = Math.max(snapshot.fileCount, files.length);

  const tabs: ChatPanelTab[] = [];
  if (liveHas) tabs.push({ id: "live", label: t.tabLive });
  if (fileCount) tabs.push({ id: "files", label: t.tabFiles, count: fileCount });
  if (alarms.length) tabs.push({ id: "alarms", label: t.tabAlarms, count: alarms.length });
  if (snapshot.sourceCount) tabs.push({ id: "sources", label: t.tabSources, count: snapshot.sourceCount });

  return {
    tabs,
    count: snapshot.results.length + fileCount + alarms.length,
    live: { groups: live, more: Math.max(0, results.length - shownResults.length) + (snapshot.resultsTruncated ? 1 : 0) },
    files: {
      tiles: files.slice(0, PANEL_FILE_TILES).map((file) => {
        const kind = fileKind(file.mediaType, file.path);
        return {
          key: `file:${file.path}`,
          path: file.path,
          name: fileName(file.path),
          size: input.formatSize(file.size),
          kind,
          title: `${fileName(file.path)} · ${file.origin === "user" ? input.fromYou : input.fromGustav}`,
        };
      }),
      more: Math.max(0, fileCount - Math.min(files.length, PANEL_FILE_TILES)),
      working: snapshot.working.count
        ? {
            count: snapshot.working.count,
            rows: workingRows,
            used: input.formatSize(storage.usedBytes),
            max: input.formatSize(storage.maxBytes),
            percent: storage.maxBytes > 0 ? Math.min(100, (storage.usedBytes / storage.maxBytes) * 100) : 0,
          }
        : null,
    },
    alarms,
    sources: {
      cloud: sources.filter((source) => source.kind === "resource").map((source) => sourceRow(source, input)),
      web: sources.filter((source) => source.kind !== "resource").map((source) => sourceRow(source, input)),
      more: Math.max(0, snapshot.sourceCount - snapshot.sources.length),
    },
  };
};

/** A mail file read for its preview: whom it goes to, its subject and its text (the head ends at the first blank line). */
export const readMailFile = (text: string): { to: string; subject: string; body: string } => {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blank = lines.indexOf("");
  const head = blank === -1 ? lines : lines.slice(0, blank);
  const fields = new Map<string, string>();
  let last = "";
  for (const line of head) {
    // A folded field goes on in the next line, which starts with a space or a tab.
    if (/^[ \t]/.test(line) && last) fields.set(last, `${fields.get(last)} ${line.trim()}`);
    else {
      const field = /^([!-9;-~]+):[ \t]*(.*)$/.exec(line);
      if (!field) continue;
      last = field[1]!.toLowerCase();
      fields.set(last, field[2]!.trim());
    }
  }
  // Without a head (a file that is only text), all of it is the text.
  if (!fields.size) return { to: "", subject: "", body: text.trim() };
  const body = blank === -1 ? "" : lines.slice(blank + 1).join("\n");
  return { to: fields.get("to") ?? "", subject: fields.get("subject") ?? "", body: body.trim() };
};
