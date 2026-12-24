import type { AiConversationSource, AiFileStat } from "@k2b/cloud/ai";
import type { AssistantChatContextSnapshot } from "../../chat-context";
import { aiWakeupWhen } from "../../wakeup-when";
import { type ContextBoxJump, type ContextBoxOpen, contextBoxResultRow } from "../chat-context-box";
import { fileKind } from "../chat-sidebar-model";
import type { ChatPanelText } from "./chat-panel-messages";

/** The overview stays open while a single optional tab shows details from the same chat. */
export type ChatPanelTabId = "live" | "files" | "context" | "alarms" | "sources";
export type ChatPanelTab = { id: ChatPanelTabId; label: string; count?: number };
export type FileKindName = ReturnType<typeof fileKind>;

/** One row of the panel: a mark, a name and one line under it; a click opens it. */
export type ChatPanelRow = {
  key: string;
  detail?: "context";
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
 * The file a row unfolds: a view is drawn as in the chat, a mail (a draft Gustav wrote) as a mail, anything else in the
 * file viewer. A recording needs only the player's height, known before the file loads.
 */
export type ChatPanelUnfold = { key: string; path: string; name: string; view: boolean; audio: boolean; mail: boolean };

// Within a row the viewer follows the file revision, even if the name stays the same.
const revision = (file: AiFileStat) => `${file.version}:${file.updatedAt}`;

const isMail = (mediaType: string, path: string) => mediaType === "message/rfc822" || /\.eml$/i.test(path);

export type ChatPanelGroup = { key: string; label: string; rows: ChatPanelRow[] };
export type ChatPanelTile = {
  key: string;
  path: string;
  name: string;
  size: string;
  kind: FileKindName;
  audioIcon?: string;
  title: string;
};

export type ChatPanelModel = {
  tabs: ChatPanelTab[];
  live: { groups: ChatPanelGroup[]; more: boolean };
  files: {
    tiles: ChatPanelTile[];
    /** Files beyond the tiles the panel draws: "Show all" opens the chat's overview. */
    more: boolean;
    working: { count: number; rows: ChatPanelRow[]; used: string; max: string; percent: number } | null;
  };
  alarms: ChatPanelRow[];
  sources: { cloud: ChatPanelRow[]; web: ChatPanelRow[]; more: boolean };
};

/** Results "Now" lists before "Show all"; the overview holds every one. */
export const PANEL_LIVE_RESULTS = 3;
/** File tiles the panel draws before "Show all" (the snapshot carries up to 500). */
export const PANEL_FILE_TILES = 60;
/** Sources visible beside the project before opening the Sources tab. */
const SOURCE_ROWS = 2;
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
};

const isAudio = (file: Pick<AiFileStat, "mediaType" | "path">) => file.mediaType.startsWith("audio/") || /\.wav$/i.test(file.path);
const audioIcon = (file: Pick<AiFileStat, "mediaType" | "path" | "dictationRecordedAt">) =>
  file.dictationRecordedAt ? "ti ti-microphone" : isAudio(file) ? "ti ti-volume" : undefined;

const fileRow = (file: AiFileStat, input: ChatPanelInput, meta: string): ChatPanelRow => {
  const kind = fileKind(file.mediaType, file.path);
  const name = fileName(file.path);
  return {
    key: `file:${file.path}`,
    icon: audioIcon(file) ?? kindIcon[kind],
    kind,
    title: name,
    meta,
    tooltip: file.path,
    open: { kind: "file", path: file.path, title: name },
    act: { kind: "download", path: file.path, name, label: input.t.download, icon: "ti ti-download" },
    unfold: { key: revision(file), path: file.path, name, view: false, audio: isAudio(file), mail: isMail(file.mediaType, file.path) },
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
  const files = newestFirst(
    snapshot.files,
    (file) => file.updatedAt,
    (file) => file.path,
  );
  const alarms = alarmRows(snapshot, input);
  const sources = snapshot.sources.filter(readable);

  // A delivery and its file are the same item. Keep the delivery's jump and preview,
  // but use the latest timestamp even if the file was changed afterwards.
  const deliveries = new Map<string, AssistantChatContextSnapshot["results"][number]>();
  for (const result of snapshot.results) {
    const key = result.file ? "file:" + result.file.path : "result:" + result.key;
    const previous = deliveries.get(key);
    if (!previous || Date.parse(previous.deliveredAt) < Date.parse(result.deliveredAt)) deliveries.set(key, result);
  }
  const candidates = files.map((file) => {
    const key = "file:" + file.path;
    const result = deliveries.get(key);
    deliveries.delete(key);
    const at = result && Date.parse(result.deliveredAt) > Date.parse(file.updatedAt) ? result.deliveredAt : file.updatedAt;
    return result ? { key, at, file, result } : { key, at, file, result: undefined };
  });
  const recent = newestFirst(
    [...candidates, ...Array.from(deliveries, ([key, result]) => ({ key, at: result.deliveredAt, file: undefined, result }))],
    (item) => item.at,
    (item) => item.key,
  );
  const isScript = (item: (typeof recent)[number]) => {
    const file = item.file ?? item.result.file;
    return file && !item.result?.view && fileKind(file.mediaType, file.path) === "script";
  };
  const documents = recent.filter((item) => !isScript(item));
  const scripts = recent.filter(isScript);
  const recentRow = ({ file, result }: (typeof recent)[number]): ChatPanelRow => {
    if (!result)
      return fileRow(file, input, [file.origin === "user" ? input.fromYou : input.fromGustav, input.formatSize(file.size)].join(" · "));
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
    return {
      key: row.key,
      icon:
        (result.file && !result.view ? audioIcon(file ?? result.file) : undefined) ??
        (kind && kind !== "other" ? row.icon : sign(result.view ? row.icon : result.icon, "ti ti-sparkles")),
      ...(kind && kind !== "other" ? { kind } : {}),
      title: row.title,
      // What the result is in Gustav's words ("Mail-Entwurf, noch nicht gesendet").
      meta: result.description ?? row.trailing,
      tooltip: row.tooltip,
      open: row.open,
      ...(jump ? { act: { kind: "jump" as const, target: jump, label: t.showInChat, icon: "ti ti-message-2" } } : {}),
      ...(result.file
        ? {
            unfold: {
              key: file ? revision(file) : result.deliveredAt,
              path: result.file.path,
              name: fileName(result.file.path),
              view: !!result.view,
              audio: isAudio(result.file),
              mail: isMail(result.file.mediaType, result.file.path),
            },
          }
        : {}),
    };
  };
  const recentRows = documents.slice(0, PANEL_LIVE_RESULTS).map(recentRow);
  const codeRows = scripts.slice(0, NEXT_ROWS).map(recentRow);
  const attention = alarms.filter((row) => row.end?.kind === "catch-up");
  const next = alarms.filter((row) => row.end?.kind === "text").slice(0, NEXT_ROWS);
  const liveHas = recent.length > 0 || snapshot.fileCount > 0 || alarms.length > 0 || snapshot.sourceCount > 0;
  const contextRows: ChatPanelRow[] = [];
  if (input.project)
    contextRows.push({
      key: "context",
      detail: "context",
      icon: sign(input.project.icon, "ti ti-folder"),
      title: input.project.name,
      meta: input.project.meta,
      open: { kind: "none" },
    });
  contextRows.push(...sources.slice(0, SOURCE_ROWS).map((source) => sourceRow(source, input)));
  const memory = snapshot.memories[0];
  const skill = snapshot.skills[0];
  if (memory)
    contextRows.push({
      key: "memory:" + memory.id,
      detail: "context",
      icon: "ti ti-brain",
      title: memory.content,
      meta: t.memory,
      open: { kind: "none" },
    });
  if (skill)
    contextRows.push({
      key: "skill:" + skill.name,
      detail: "context",
      icon: "ti ti-wand",
      title: skill.name,
      meta: t.skill,
      open: { kind: "none" },
    });
  if (!input.project && input.context && !memory && !skill)
    contextRows.push({
      key: "context",
      detail: "context",
      icon: "ti ti-adjustments",
      title: t.context,
      meta: input.context.meta,
      open: { kind: "none" },
    });
  const live: ChatPanelGroup[] = [];
  if (attention.length) live.push({ key: "attention", label: t.needsYou, rows: attention });
  if (recentRows.length) live.push({ key: "recent", label: t.recent, rows: recentRows });
  if (liveHas && contextRows.length) live.push({ key: "context", label: t.used, rows: contextRows });
  if (codeRows.length || next.length)
    live.push({
      key: "next",
      label: codeRows.length ? (next.length ? t.codeAndAlarms : t.tabCode) : t.tabAlarms,
      rows: [...codeRows, ...next],
    });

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
    live: {
      groups: live,
      more: recent.length > recentRows.length + codeRows.length || snapshot.resultsTruncated || fileCount > files.length,
    },
    files: {
      tiles: files.slice(0, PANEL_FILE_TILES).map((file) => {
        const kind = fileKind(file.mediaType, file.path);
        return {
          key: `file:${file.path}`,
          path: file.path,
          name: fileName(file.path),
          size: input.formatSize(file.size),
          kind,
          audioIcon: audioIcon(file),
          title: `${fileName(file.path)} · ${file.origin === "user" ? input.fromYou : input.fromGustav}`,
        };
      }),
      more: fileCount > Math.min(files.length, PANEL_FILE_TILES),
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
      more: snapshot.sourceCount > snapshot.sources.length,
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
