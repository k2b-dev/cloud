import { mkdir, readFile, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import {
  arg,
  type CloudCliContext,
  type CloudCliText,
  cliAmbiguityText,
  cloudResourceUrl,
  command,
  confirmFlag,
  createAccessCommands,
  defineCliCommands,
  flag,
  localizeCloudCliText,
  parseCliAddress,
  printRows,
  printStructured,
  withCloudResourcePermalink,
} from "@k2b/cloud/cli";
import type { AccessEntry, PermissionLevel, Principal } from "@k2b/cloud/contracts";
import { findNamedBlocks, type NamedBlockType, namedBlockBody } from "@k2b/editor/markdown/lib/named-blocks";
import { readProperties } from "@k2b/editor/markdown/lib/property-block";
import { accountOf } from "@k2b/editor/values";
import {
  ANNOTATION_AGENT_HELP,
  ANNOTATION_COMMAND_GROUP,
  annotationCommand,
  formatAnnotationReply,
  formatAnnotationThread,
  readAnnotationThread,
} from "./cli-annotations";
import {
  assertMirrorServer,
  fetchOutline,
  fileLinesToNoteLines,
  findManifestFolder,
  findManifestNote,
  findMirror,
  frontMatterLineCount,
  lastEditLine,
  localFileState,
  MANIFEST_FILE,
  type Manifest,
  type ManifestNote,
  manifestFiles,
  mirrorLineOffset,
  newManifest,
  type OutlineEntry,
  PULLED_FRONT_MATTER_LINES,
  readManifest,
  restoreMirrorLinks,
  type SyncReport,
  stripFrontMatter,
  syncMirror,
  writeManifest,
} from "./cli-mirror";
import type { Annotation, AnnotationProjection } from "./lib/annotation-contracts";
import { NOTE_DELETE_PERMISSIONS } from "./lib/note-delete-permission";
import {
  applyNoteEdits,
  type NoteEditBlockSummary,
  type NoteEditOperation,
  noteBlockHash,
  noteContentHash,
  summarizeNoteEditBlocks,
} from "./lib/note-edit";
import { compareNoteOrder } from "./lib/note-order";
import { noteSlug } from "./lib/note-path";
import { findProperty, type NoteProperty, PROPERTY_KINDS, propertyAccounts, propertyEdit, propertyValues } from "./lib/note-properties";
import { hasNoteTitleHeading, withNoteTitle } from "./lib/note-title";
import { normalizePageTemplateName } from "./lib/page-templates";
import { PRESENTATION_MODES } from "./lib/presentation-mode";
import { propertyMessages } from "./lib/property-messages";

type Notebook = {
  id: string;
  name: string;
  description: string | null;
  icon: string | null;
  homepageNoteId: string | null;
  defaultPresentationMode: string;
  defaultNoteTitleTemplate: string;
  noteDeletePermission: string;
  createdAt: string;
  updatedAt: string;
};

type Note = {
  id: string;
  notebookId: string;
  parentId: string | null;
  title: string;
  position: number;
  hasChildren: boolean;
  contentMd: string | null;
  createdAt: string;
  updatedAt: string;
  lockedAt: string | null;
};

type NoteEditResponse = {
  note: Note;
  content: string;
  changed: boolean;
  beforeHash: string;
  afterHash: string;
  blocks: NoteEditBlockSummary[];
};

type Page<T> = { data: T[]; pagination: { page: number; per_page: number; total: number; has_next: boolean } };

type Attachment = { id: string; filename: string; mimeType: string; sizeBytes: number; kind: "image" | "file"; createdAt: string };

type MessageResponse = { message: string };

type TreeNode = { id: string; title: string; hasChildren: boolean; updatedAt: string; children: TreeNode[] };

/** A resolved note: IDs always, the mirror when the address was a mirror file. */
type NoteTarget = {
  notebookId: string;
  noteId: string;
  note?: Note;
  mirror?: { root: string; manifest: Manifest; entry: ManifestNote };
};

type Mirror = { root: string; relPath: string; manifest: Manifest };

const NOTE_ID = /^[A-Za-z0-9]{6}$/;
/** Help suffix of every line flag of `edit`. */
const LINES_OF = {
  en: " (numbered as `cat --numbered` shows the same address; a mirror file counts its own lines)",
  de: " (nummeriert wie `cat --numbered` für dieselbe Adresse; eine Spiegeldatei zählt ihre eigenen Zeilen)",
};
const JSON_HEADERS = { "Content-Type": "application/json" };

const api = (notebookId: string, suffix = "") => `/api/notebooks/${encodeURIComponent(notebookId)}${suffix}`;
const noteApi = (target: { notebookId: string; noteId: string }, suffix = "") =>
  api(target.notebookId, `/notes/${encodeURIComponent(target.noteId)}${suffix}`);

const annotationApi = (target: { noteId: string }, suffix = "") =>
  `/api/notebooks/notes/${encodeURIComponent(target.noteId)}/annotations${suffix}`;

const isHttpStatus = (error: unknown, status: number): boolean => error instanceof Error && error.message.startsWith(`${status} `);

const expandHome = (path: string): string => (path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path);

const looksLocal = (raw: string): boolean => parseCliAddress(raw).kind === "local";

/** `content` with line numbers from `offset + 1`: the lines of a mirror file start below its front matter. */
const formatNumberedLines = (content: string, offset: number): string =>
  content
    .split("\n")
    .map((line, index) => `${String(offset + index + 1).padStart(4, " ")} | ${line}`)
    .join("\n");

const shiftBlockLines = (blocks: NoteEditBlockSummary[], offset: number): NoteEditBlockSummary[] =>
  blocks.map((block) => ({ ...block, line: block.line + offset, startLine: block.startLine + offset, endLine: block.endLine + offset }));

const parseLineRange = (value: string): { startLine: number; endLine: number } => {
  const [startRaw, endRaw] = value.split(":");
  const startLine = Number.parseInt(startRaw ?? "", 10);
  const endLine = Number.parseInt(endRaw ?? startRaw ?? "", 10);
  if (!/^\d+(?::\d+)?$/.test(value) || !Number.isSafeInteger(startLine) || startLine < 1 || endLine < startLine)
    throw new Error(`Invalid line range "${value}". Use 1-based "start:end".`);
  return { startLine, endLine };
};

const parseLineValue = (value: string): number => {
  const line = Number.parseInt(value, 10);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(line) || line < 1)
    throw new Error(`Invalid line "${value}". Use a 1-based line number.`);
  return line;
};

/** Index of the first ATX level-1 heading outside fenced code, or -1. */
const firstHeadingLine = (lines: string[]): number => {
  let fence: string | null = null;
  for (const [index, line] of lines.entries()) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    if (/^\s{0,3}#(?:[\t ]+|$)/.test(line)) return index;
  }
  return -1;
};

function notebooksCommands(locale?: string) {
  const t = (text: CloudCliText) => localizeCloudCliText(locale, text);

  // ==========================
  // Shared helpers
  // ==========================

  const readContentSource = async (from: string | undefined, content: string | undefined): Promise<string | undefined> => {
    if (from !== undefined && content !== undefined)
      throw new Error(t({ en: "Pass only one of --from or --content.", de: "Übergib nur --from oder --content." }));
    if (content !== undefined) return content;
    if (from === "-") return Bun.stdin.text();
    if (from !== undefined) return readFile(expandHome(from), "utf8");
    return undefined;
  };

  const requireContent = async (from: string | undefined, content: string | undefined): Promise<string> => {
    const value = await readContentSource(from, content);
    if (value === undefined)
      throw new Error(
        t({
          en: "Missing content. Pass --from <file|-> or --content <text>.",
          de: "Inhalt fehlt. Übergib --from <datei|-> oder --content <text>.",
        }),
      );
    return value;
  };

  /** Fail before any request when nobody can answer the confirmation prompt. */
  const requireConfirmable = (yes: boolean): void => {
    if (!yes && !process.stdin.isTTY)
      throw new Error(t({ en: "Refusing without confirmation. Pass --yes.", de: "Abgebrochen ohne Bestätigung. Übergib --yes." }));
  };

  const confirm = async (yes: boolean, question: string): Promise<void> => {
    requireConfirmable(yes);
    if (yes) return;
    const prompt = createInterface({ input: process.stdin, output: process.stderr });
    const answer = await prompt.question(`${question} [y/N] `);
    prompt.close();
    if (!/^(?:y|yes|j|ja)$/i.test(answer.trim())) throw new Error(t({ en: "Cancelled.", de: "Abgebrochen." }));
  };

  const rethrowConflict = (error: unknown): never => {
    if (isHttpStatus(error, 409) && /hash|updatedAt|changed|geändert|Konflikt|conflict/i.test(String((error as Error).message)))
      throw new Error(
        t({
          en: "409 The note changed elsewhere since you pulled or read it. Pull first (`cld notebooks pull <dir>`) or read it again, then retry.",
          de: "409 Die Notiz wurde seit deinem Pull oder Lesen anderswo geändert. Führe zuerst `cld notebooks pull <ordner>` aus oder lies sie erneut und versuche es dann noch einmal.",
        }),
      );
    throw error;
  };

  // ==========================
  // Addressing
  // ==========================

  const getNotebook = async (ctx: CloudCliContext, ref: string): Promise<Notebook> => {
    if (NOTE_ID.test(ref)) {
      try {
        return await ctx.readJson<Notebook>(await ctx.fetch(api(ref)));
      } catch (error) {
        if (!isHttpStatus(error, 404)) throw error;
      }
    }
    const page = await ctx.readJson<Page<Notebook>>(await ctx.fetch(`/api/notebooks?${new URLSearchParams({ q: ref, per_page: "100" })}`));
    const matches = page.data.filter((item) => item.name === ref);
    if (matches.length === 1) return matches[0]!;
    const list = (items: Notebook[]) => items.map((item) => `${item.name} (${item.id})`).join(", ");
    if (matches.length > 1)
      throw new Error(
        t(
          cliAmbiguityText({
            value: ref,
            resources: { en: "notebooks", de: "Notizbüchern" },
            candidates: matches.map((item) => ({ path: item.name, id: item.id })),
          }),
        ),
      );
    throw new Error(
      t({
        en: `No notebook has the ID or exact name "${ref}".${page.data.length ? ` Similar: ${list(page.data.slice(0, 5))}` : ""}`,
        de: `Kein Notizbuch hat die ID oder den exakten Namen „${ref}“.${page.data.length ? ` Ähnlich: ${list(page.data.slice(0, 5))}` : ""}`,
      }),
    );
  };

  const openMirror = async (ctx: CloudCliContext, raw: string): Promise<Mirror | null> => {
    const found = await findMirror(expandHome(raw));
    if (!found) return null;
    const manifest = await readManifest(found.root);
    assertMirrorServer(manifest, ctx.options.server);
    return { ...found, manifest };
  };

  const requireMirror = async (ctx: CloudCliContext, raw: string): Promise<Mirror> => {
    const mirror = await openMirror(ctx, raw);
    if (mirror) return mirror;
    throw new Error(
      t({
        en: `"${raw}" is not a note address. Use a note ID, <notebook>:<path>, or a file inside a pulled mirror.`,
        de: `„${raw}“ ist keine Notizadresse. Verwende eine Notiz-ID, <notizbuch>:<pfad> oder eine Datei in einem gepullten Spiegel.`,
      }),
    );
  };

  /** `<notebook>:<path>` split; null for an ID, a name, or a local path. */
  const splitNotebookPath = (raw: string): { notebook: string; path: string } | null => {
    const address = parseCliAddress(raw);
    return address.kind === "path" ? { notebook: address.container, path: address.path } : null;
  };

  const resolvePath = async (ctx: CloudCliContext, notebookId: string, path: string): Promise<Note & { path: string }> =>
    ctx.readJson<Note & { path: string }>(await ctx.fetch(api(notebookId, `/resolve?${new URLSearchParams({ path })}`)));

  /** Resolve a note address: note ID, `<notebook>:<path>`, or a mirror file. */
  const resolveNote = async (ctx: CloudCliContext, raw: string): Promise<NoteTarget> => {
    const address = parseCliAddress(raw);
    if (address.kind === "ref" && NOTE_ID.test(raw)) {
      const note = await ctx.readJson<Note>(await ctx.fetch(`/api/notebooks/notes/${encodeURIComponent(raw)}`));
      return { notebookId: note.notebookId, noteId: note.id, note };
    }
    if (address.kind === "path") {
      const notebook = await getNotebook(ctx, address.container);
      if (!address.path.replace(/\//g, "").trim())
        throw new Error(
          t({ en: `"${raw}" is the notebook root, not a note.`, de: `„${raw}“ ist die oberste Ebene des Notizbuchs, keine Notiz.` }),
        );
      const note = await resolvePath(ctx, notebook.id, address.path);
      return { notebookId: notebook.id, noteId: note.id, note };
    }
    const mirror = await requireMirror(ctx, raw);
    const entry = findManifestNote(mirror.manifest, mirror.relPath);
    if (!entry)
      throw new Error(
        t({
          en: `${mirror.relPath || "."} is not a note in the mirror manifest. Run \`cld notebooks pull ${mirror.root}\`, or write the file to create it.`,
          de: `${mirror.relPath || "."} ist keine Notiz im Spiegel-Manifest. Führe \`cld notebooks pull ${mirror.root}\` aus oder schreibe die Datei, um sie anzulegen.`,
        }),
      );
    return { notebookId: mirror.manifest.notebook.id, noteId: entry.id, mirror: { root: mirror.root, manifest: mirror.manifest, entry } };
  };

  const loadNote = async (ctx: CloudCliContext, target: NoteTarget): Promise<Note> =>
    target.note ?? ctx.readJson<Note>(await ctx.fetch(noteApi(target)));

  /** Notebook plus an optional note below it: `<notebook>`, `<notebook>:<path>`, or a mirror folder or file. */
  const resolveScope = async (
    ctx: CloudCliContext,
    raw: string,
  ): Promise<{ notebook: { id: string; name: string }; noteId: string | null }> => {
    if (looksLocal(raw)) {
      const mirror = await requireMirror(ctx, raw);
      const entry = mirror.relPath ? findManifestNote(mirror.manifest, mirror.relPath) : null;
      if (mirror.relPath && !entry)
        throw new Error(
          t({ en: `${mirror.relPath} is not in the mirror manifest.`, de: `${mirror.relPath} ist nicht im Spiegel-Manifest.` }),
        );
      return { notebook: mirror.manifest.notebook, noteId: entry?.id ?? null };
    }
    const split = splitNotebookPath(raw);
    const notebook = await getNotebook(ctx, split?.notebook ?? raw);
    const path = split?.path.replace(/^\/+|\/+$/g, "") ?? "";
    return { notebook: { id: notebook.id, name: notebook.name }, noteId: path ? (await resolvePath(ctx, notebook.id, path)).id : null };
  };

  /** A notebook: `<notebook>`, `<notebook>:`, or a path inside its mirror. */
  const resolveNotebookRef = async (ctx: CloudCliContext, raw: string): Promise<Notebook> => {
    if (looksLocal(raw)) return getNotebook(ctx, (await requireMirror(ctx, raw)).manifest.notebook.id);
    return getNotebook(ctx, raw.endsWith(":") ? raw.slice(0, -1) : raw);
  };

  type PageTemplate = { id: string; name: string; description: string | null; builtIn: boolean };
  /** A name as the notebook compares it: normalized, ignoring case. */
  const templateNameKey = (name: string) => (normalizePageTemplateName(name) ?? name.trim()).toLowerCase();
  const listPageTemplates = async (ctx: CloudCliContext, notebookId: string) =>
    ctx.readJson<PageTemplate[]>(await ctx.fetch(api(notebookId, "/page-templates")));

  /** A page template of the notebook by ID or exact name, ignoring case as the notebook does. */
  const resolvePageTemplate = async (ctx: CloudCliContext, notebookId: string, raw: string): Promise<PageTemplate> => {
    const templates = await listPageTemplates(ctx, notebookId);
    const byId = templates.find((template) => template.id === raw);
    if (byId) return byId;
    const name = templateNameKey(raw);
    const matches = templates.filter((template) => templateNameKey(template.name) === name);
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1)
      throw new Error(
        t(
          cliAmbiguityText({
            value: raw,
            resources: { en: "templates", de: "Vorlagen" },
            candidates: matches.map((template) => ({ path: template.name, id: template.id })),
          }),
        ),
      );
    throw new Error(
      t({
        en: `No template of this notebook has the ID or name "${raw}". Run \`cld notebooks page-templates list\` to see them.`,
        de: `Keine Vorlage dieses Notizbuchs hat die ID oder den Namen „${raw}“. \`cld notebooks page-templates list\` zeigt sie.`,
      }),
    );
  };

  // ==========================
  // Mirror write-back
  // ==========================

  const reportSync = (ctx: CloudCliContext, report: SyncReport) => {
    for (const kept of report.kept) {
      const reason = {
        "local-changes": t({ en: "local changes", de: "lokale Änderungen" }),
        "changed-on-both-sides": t({ en: "changed locally and on the server", de: "lokal und auf dem Server geändert" }),
        "deleted-on-server": t({ en: "local changes, note deleted on the server", de: "lokale Änderungen, Notiz auf dem Server gelöscht" }),
        "path-occupied": t({ en: "another local file is in the way", de: "eine andere lokale Datei ist im Weg" }),
      }[kept.reason];
      ctx.error(`${t({ en: "Kept", de: "Behalten" })} ${kept.path}: ${reason}`);
    }
  };

  const refreshMirror = async (
    ctx: CloudCliContext,
    mirror: { root: string; manifest: Manifest },
    writtenNoteId?: string,
  ): Promise<{ manifest: Manifest; report: SyncReport }> => {
    // The written note now holds what was just uploaded, so its file takes the server copy.
    const refetch = new Set(writtenNoteId ? [writtenNoteId] : []);
    const synced = await syncMirror(ctx, { root: mirror.root, manifest: mirror.manifest, force: false, refetch });
    reportSync(ctx, synced.report);
    return synced;
  };

  const mirrorPathOf = (manifest: Manifest, noteId: string): string | undefined => manifest.notes.find((note) => note.id === noteId)?.path;

  /**
   * Content to upload, with the relative links that pull writes turned back into `note://` and `attach://` links. They
   * resolve from the `--from` file when it lies in a mirror, otherwise from the mirror file being written (`target`).
   */
  const restoreUploadLinks = async (
    content: string,
    from: string | undefined,
    target: { path: string; manifest: Manifest } | undefined,
  ): Promise<string> => {
    const origin = from !== undefined && from !== "-" ? await findMirror(expandHome(from)) : null;
    const base = origin ? { path: origin.relPath, manifest: await readManifest(origin.root) } : target;
    return base ? restoreMirrorLinks(content, base.path, manifestFiles(base.manifest)) : content;
  };

  // ==========================
  // Commands
  // ==========================

  const pageFlags = {
    page: flag.int({ min: 1, description: t({ en: "Page number", de: "Seitennummer" }) }),
    perPage: flag.int({ name: "per-page", min: 1, max: 100, description: t({ en: "Items per page", de: "Einträge pro Seite" }) }),
  };
  const noteArg = {
    note: arg.required({
      valueLabel: "note",
      description: t({
        en: "Note ID, <notebook>:<path>, or a file in a pulled mirror",
        de: "Notiz-ID, <notizbuch>:<pfad> oder eine Datei in einem gepullten Spiegel",
      }),
    }),
  };
  const notebookArg = {
    notebook: arg.required({
      valueLabel: "notebook",
      description: t({
        en: "Notebook ID or exact name, or a pulled mirror folder",
        de: "Notizbuch-ID oder exakter Name oder ein gepullter Spiegelordner",
      }),
    }),
  };
  const inputFlags = {
    from: flag.string({
      valueLabel: "file|-",
      description: t({ en: "Read Markdown from a file, or - for stdin", de: "Markdown aus einer Datei lesen, - für stdin" }),
    }),
    content: flag.string({ description: t({ en: "Markdown given inline", de: "Markdown direkt angeben" }) }),
  };
  const withQuery = (path: string, query: Record<string, string | number | undefined>) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== "") params.set(key, String(value));
    const rendered = params.toString();
    return rendered ? `${path}?${rendered}` : path;
  };

  const buildTree = (outline: OutlineEntry[], rootId: string | null): TreeNode[] => {
    const byParent = new Map<string | null, OutlineEntry[]>();
    for (const entry of outline) byParent.set(entry.parentId, [...(byParent.get(entry.parentId) ?? []), entry]);
    const build = (parentId: string | null, depth: number): TreeNode[] =>
      depth > 64
        ? []
        : (byParent.get(parentId) ?? []).sort(compareNoteOrder(locale ?? "en", (note) => note.id)).map((entry) => ({
            id: entry.id,
            title: entry.title,
            hasChildren: entry.hasChildren,
            updatedAt: entry.updatedAt,
            children: build(entry.id, depth + 1),
          }));
    return build(rootId, 0);
  };

  const buildEditOperation = async (flags: {
    from?: string;
    content?: string;
    replaceLines?: string;
    deleteLines?: string;
    insertBeforeLine?: string;
    insertAfterLine?: string;
    replaceBlock?: string;
    appendBlock?: string;
    prependBlock?: string;
    append: boolean;
    prepend: boolean;
    setProperty?: string;
    type?: string;
    index?: number;
    includeHandle: boolean;
  }): Promise<NoteEditOperation> => {
    const chosen = [
      flags.replaceLines,
      flags.deleteLines,
      flags.insertBeforeLine,
      flags.insertAfterLine,
      flags.replaceBlock,
      flags.appendBlock,
      flags.prependBlock,
      flags.append || undefined,
      flags.prepend || undefined,
      flags.setProperty,
    ].filter((value) => value !== undefined);
    if (chosen.length !== 1)
      throw new Error(
        t({
          en: "Pass exactly one edit operation per invocation. Use `write` to replace the whole note.",
          de: "Übergib genau eine Bearbeitung pro Aufruf. Verwende `write`, um die ganze Notiz zu ersetzen.",
        }),
      );
    const content = () => requireContent(flags.from, flags.content);
    const block = {
      ...(flags.type ? { type: flags.type as NamedBlockType } : {}),
      ...(flags.index !== undefined ? { index: flags.index } : {}),
    };
    if (flags.setProperty !== undefined) {
      const at = flags.setProperty.indexOf("=");
      if (at < 1)
        throw new Error(
          t({
            en: 'Write --set-property as "Name=value"; nothing behind "=" takes the value away.',
            de: 'Schreibe --set-property als "Name=Wert"; nichts hinter „=“ entfernt den Wert.',
          }),
        );
      const value = flags.setProperty.slice(at + 1).trim();
      return { kind: "set-property", property: flags.setProperty.slice(0, at).trim(), value: value === "" ? null : value };
    }
    if (flags.replaceLines) return { kind: "replace-lines", ...parseLineRange(flags.replaceLines), content: await content() };
    if (flags.deleteLines) return { kind: "delete-lines", ...parseLineRange(flags.deleteLines) };
    if (flags.insertBeforeLine)
      return { kind: "insert-before-line", line: parseLineValue(flags.insertBeforeLine), content: await content() };
    if (flags.insertAfterLine) return { kind: "insert-after-line", line: parseLineValue(flags.insertAfterLine), content: await content() };
    if (flags.replaceBlock)
      return { kind: "replace-block", name: flags.replaceBlock, ...block, includeHandle: flags.includeHandle, content: await content() };
    if (flags.appendBlock) return { kind: "append-block", name: flags.appendBlock, ...block, content: await content() };
    if (flags.prependBlock) return { kind: "prepend-block", name: flags.prependBlock, ...block, content: await content() };
    if (flags.append) return { kind: "append", content: await content() };
    return { kind: "prepend", content: await content() };
  };

  const listProperties = async (ctx: CloudCliContext, notebookId: string) =>
    ctx.readJson<NoteProperty[]>(await ctx.fetch(api(notebookId, "/properties")));
  const noSuchProperty = (raw: string) =>
    new Error(
      t({
        en: `This notebook has no property "${raw}". Run \`cld notebooks properties list\` to see them.`,
        de: `Dieses Notizbuch hat keine Eigenschaft „${raw}“. \`cld notebooks properties list\` zeigt sie.`,
      }),
    );
  const resolveProperty = async (ctx: CloudCliContext, notebookId: string, raw: string): Promise<NoteProperty> => {
    const property = findProperty(await listProperties(ctx, notebookId), raw);
    if (!property) throw noSuchProperty(raw);
    return property;
  };
  const propertyApi = (notebookId: string, key: string) => api(notebookId, `/properties/${encodeURIComponent(key)}`);
  const propertyUsage = async (ctx: CloudCliContext, notebookId: string, key: string, kind?: NoteProperty["kind"]) =>
    ctx.readJson<{ notes: number; unfit: number }>(await ctx.fetch(withQuery(`${propertyApi(notebookId, key)}/usage`, { kind })));
  const propertyArgs = {
    ...notebookArg,
    property: arg.required({
      valueLabel: "property",
      description: t({ en: "Name or key of the property", de: "Name oder Schlüssel der Eigenschaft" }),
    }),
  };
  const kindName = (kind: NoteProperty["kind"]) => propertyMessages.resolve([locale ?? "en"]).t[kind];
  /** The values of a note under the names people see. */
  const readNoteProperties = async (ctx: CloudCliContext, note: Note) => {
    const values = readProperties(note.contentMd ?? "");
    if (values.length === 0) return [];
    const properties = await listProperties(ctx, note.notebookId);
    const accounts = new Map((await findPeople(ctx, { user_ids: propertyAccounts(values, properties) })).map(({ id, uid }) => [id, uid]));
    // A person reads as their account, which `--set-property` takes as well.
    const accountFor = (member: string) => accounts.get(accountOf(member) ?? "");
    return propertyValues(values, properties, locale ?? "en", accountFor).map(({ key, name, kind, value, text, unfit }) => ({
      key,
      name,
      kind,
      value: kind === "person" ? text : value,
      text,
      fits: !unfit,
    }));
  };
  /** People as this person finds them elsewhere in Cloud. */
  const findPeople = async (ctx: CloudCliContext, query: { search: string } | { user_ids: string[] }) => {
    if ("user_ids" in query && query.user_ids.length === 0) return [];
    const found = await ctx.readJson<{ items: { user?: { id: string; uid: string; mail?: string | null } }[] }>(
      await ctx.fetch(
        withQuery("/api/accounts/entities", {
          kinds: "user",
          per_page: "100",
          ...("search" in query ? query : { user_ids: query.user_ids.slice(0, 100).join() }),
        }),
      ),
    );
    return found.items.flatMap(({ user }) => user ?? []);
  };
  /** The stored value for accounts and mail addresses, as the server finds them (`resolvePeople`). */
  const storedPeople = async (ctx: CloudCliContext, given: string): Promise<string> => {
    const members: string[] = [];
    for (const handle of given.split(",").flatMap((part) => part.trim() || [])) {
      const account = accountOf(handle);
      const same = (word?: string | null) => word?.toLowerCase() === handle.toLowerCase();
      const found = account ? [] : (await findPeople(ctx, { search: handle })).filter(({ uid, mail }) => same(uid) || same(mail));
      const person = found.find(({ uid }) => same(uid)) ?? (found.length === 1 ? found[0] : undefined);
      if (!account && !person)
        throw new Error(
          t({
            en: `You cannot find an account "${handle}" in Cloud. Enter the account or email address of a person whom you can find.`,
            de: `Du findest in Cloud kein Konto „${handle}“. Gib das Konto oder die E-Mail-Adresse einer Person an, die du findest.`,
          }),
        );
      members.push(`user:${account ?? person!.id}`);
    }
    return members.join(", ");
  };
  /** What the server does with a name and a value, for a result that is only computed. */
  const resolvePropertyEdit = async (
    ctx: CloudCliContext,
    notebookId: string,
    operation: NoteEditOperation,
  ): Promise<NoteEditOperation> => {
    if (operation.kind !== "set-property") return operation;
    const properties = await listProperties(ctx, notebookId);
    const person = findProperty(properties, operation.property)?.kind === "person" && operation.value;
    const edit = propertyEdit(
      properties,
      person ? { ...operation, value: await storedPeople(ctx, String(person)) } : operation,
      locale ?? "en",
    );
    if (!("refused" in edit)) return { kind: "set-property", property: edit.property.key, value: edit.value };
    if (edit.refused === "unknown") throw noSuchProperty(operation.property);
    if (edit.refused === "fact")
      throw new Error(
        t({
          en: `${edit.property.name} cannot be changed, because Cloud fills it in from the note.`,
          de: `${edit.property.name} lässt sich nicht ändern, weil Cloud den Wert aus der Notiz einträgt.`,
        }),
      );
    throw new Error(
      t({
        en: `The value does not fit ${edit.property.name}, which is of the kind ${kindName(edit.property.kind)}.`,
        de: `Der Wert passt nicht zu ${edit.property.name}, das die Art ${kindName(edit.property.kind)} hat.`,
      }),
    );
  };

  /** Where `write` puts content: an existing note, or a new note below a parent. */
  type WriteTarget =
    | { kind: "existing"; target: NoteTarget }
    | {
        kind: "new";
        notebookId: string;
        parentId: string | null;
        parentPath: string;
        name: string;
        mirror?: Mirror;
      };

  const resolveWriteTarget = async (ctx: CloudCliContext, raw: string): Promise<WriteTarget> => {
    const split = !looksLocal(raw) && !NOTE_ID.test(raw) ? splitNotebookPath(raw) : null;
    if (split) {
      const notebook = await getNotebook(ctx, split.notebook);
      const segments = split.path
        .split("/")
        .map((segment) => segment.trim())
        .filter(Boolean);
      if (segments.length === 0)
        throw new Error(
          t({ en: `"${raw}" is the notebook root, not a note.`, de: `„${raw}“ ist die oberste Ebene des Notizbuchs, keine Notiz.` }),
        );
      try {
        const note = await resolvePath(ctx, notebook.id, split.path);
        return { kind: "existing", target: { notebookId: notebook.id, noteId: note.id, note } };
      } catch (error) {
        if (!isHttpStatus(error, 404)) throw error;
      }
      return { kind: "new", notebookId: notebook.id, parentId: null, parentPath: segments.slice(0, -1).join("/"), name: segments.at(-1)! };
    }
    if (!looksLocal(raw) && NOTE_ID.test(raw)) return { kind: "existing", target: await resolveNote(ctx, raw) };

    const mirror = await requireMirror(ctx, raw);
    const entry = findManifestNote(mirror.manifest, mirror.relPath);
    if (entry)
      return {
        kind: "existing",
        target: {
          notebookId: mirror.manifest.notebook.id,
          noteId: entry.id,
          mirror: { root: mirror.root, manifest: mirror.manifest, entry },
        },
      };
    if (!mirror.relPath.endsWith(".md"))
      throw new Error(
        t({ en: `Mirror notes are .md files: ${mirror.relPath || "."}`, de: `Spiegel-Notizen sind .md-Dateien: ${mirror.relPath || "."}` }),
      );
    // `x/index.md` is the own content of the folder note `x`.
    const notePath =
      mirror.relPath.endsWith("/index.md") || mirror.relPath === "index.md" ? dirname(mirror.relPath) : mirror.relPath.slice(0, -3);
    if (notePath === ".")
      throw new Error(t({ en: "The mirror root has no index.md note.", de: "Die oberste Spiegel-Ebene hat keine index.md-Notiz." }));
    const segments = notePath.split("/");
    let parentId: string | null = null;
    let known = 0;
    for (let depth = segments.length - 1; depth > 0; depth -= 1) {
      const folder = findManifestFolder(mirror.manifest, segments.slice(0, depth).join("/"));
      if (folder) {
        parentId = folder.id;
        known = depth;
        break;
      }
    }
    return {
      kind: "new",
      notebookId: mirror.manifest.notebook.id,
      parentId,
      parentPath: segments.slice(known, -1).join("/"),
      name: segments.at(-1)!,
      mirror,
    };
  };

  const pullNotebook = async (ctx: CloudCliContext, notebookRaw: string | undefined, dirRaw: string, force: boolean) => {
    const root = resolve(expandHome(dirRaw));
    const existing = await readManifest(root).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    let manifest: Manifest;
    if (existing) {
      assertMirrorServer(existing, ctx.options.server);
      if (notebookRaw) {
        const notebook = await getNotebook(ctx, notebookRaw);
        if (notebook.id !== existing.notebook.id)
          throw new Error(
            t({
              en: `${root} mirrors ${existing.notebook.name} (${existing.notebook.id}), not ${notebook.name} (${notebook.id}).`,
              de: `${root} spiegelt ${existing.notebook.name} (${existing.notebook.id}), nicht ${notebook.name} (${notebook.id}).`,
            }),
          );
      }
      manifest = existing;
    } else {
      if (!notebookRaw)
        throw new Error(
          t({
            en: `${root} is not a notebook mirror. Pass the notebook too.`,
            de: `${root} ist kein Notizbuch-Spiegel. Gib auch das Notizbuch an.`,
          }),
        );
      const entries = await Array.fromAsync(new Bun.Glob("*").scan({ cwd: root, dot: true, onlyFiles: false })).catch(() => [] as string[]);
      if (entries.length > 0)
        throw new Error(
          t({
            en: `${root} is not empty and has no ${MANIFEST_FILE}. Pull into a new or empty folder.`,
            de: `${root} ist nicht leer und hat keine ${MANIFEST_FILE}. Pulle in einen neuen oder leeren Ordner.`,
          }),
        );
      const notebook = await getNotebook(ctx, notebookRaw);
      manifest = newManifest(ctx.options.server, { id: notebook.id, name: notebook.name });
      await mkdir(root, { recursive: true });
      await writeManifest(root, manifest);
    }
    const synced = await syncMirror(ctx, { root, manifest, force });
    const result = {
      root,
      notebook: withCloudResourcePermalink(ctx, "notebooks.notebook", synced.manifest.notebook),
      notes: synced.manifest.notes.length,
      ...synced.report,
    };
    if (!printStructured(ctx, result)) {
      reportSync(ctx, synced.report);
      ctx.print(
        t({
          en: `Pulled ${synced.manifest.notebook.name} into ${root}: ${synced.report.written.length} written, ${synced.report.removed.length} removed, ${synced.report.attachments.downloaded} attachments downloaded, ${synced.report.kept.length} kept.`,
          de: `${synced.manifest.notebook.name} nach ${root} gepullt: ${synced.report.written.length} geschrieben, ${synced.report.removed.length} entfernt, ${synced.report.attachments.downloaded} Anhänge geladen, ${synced.report.kept.length} behalten.`,
        }),
      );
    }
    if (synced.report.kept.length > 0) {
      ctx.error(
        t({
          en: "Local changes were not overwritten. Write them back with `cld notebooks write <file>`, or discard them with `pull --force`.",
          de: "Lokale Änderungen wurden nicht überschrieben. Schreibe sie mit `cld notebooks write <datei>` zurück oder verwirf sie mit `pull --force`.",
        }),
      );
      return 1;
    }
    return 0;
  };

  const notebookAccessCommands = createAccessCommands({
    resourceLabel: "notebook",
    resourceArgLabel: "notebook",
    resourceArgDescription: "Notebook ID or exact name.",
    resolveResource: async (ctx, args) => {
      if (!args[0]) throw new Error("Missing notebook.");
      const notebook = await resolveNotebookRef(ctx, args[0]);
      return { ...notebook, label: `${notebook.name} (${notebook.id})`, target: { type: "notebooks.notebook", id: notebook.id } };
    },
    list: async (ctx, notebook) => ctx.readJson<AccessEntry[]>(await ctx.fetch(api(notebook.id, "/access"))),
    grant: async (ctx, notebook, principal: Principal, permission: PermissionLevel) =>
      ctx.readJson<AccessEntry>(
        await ctx.fetch(api(notebook.id, "/access"), {
          method: "POST",
          headers: JSON_HEADERS,
          body: JSON.stringify({ principal, permission }),
        }),
      ),
    update: async (ctx, notebook, accessId, permission) => {
      await ctx.readJson<MessageResponse>(
        await ctx.fetch(api(notebook.id, `/access/${encodeURIComponent(accessId)}`), {
          method: "PATCH",
          headers: JSON_HEADERS,
          body: JSON.stringify({ permission }),
        }),
      );
    },
    revoke: async (ctx, notebook, accessId) => {
      await ctx.readJson<MessageResponse>(
        await ctx.fetch(api(notebook.id, `/access/${encodeURIComponent(accessId)}`), { method: "DELETE" }),
      );
    },
    examples: {
      list: ['cld notebooks access list "Product Notes"', "cld notebooks access list nhTHpc --include-service-accounts"],
      grant: [
        'cld notebooks access grant "Product Notes" --user valentin.kolb --permission read',
        'cld notebooks access grant "Product Notes" --group "Editors" --permission write',
        'cld notebooks access grant "Product Notes" --service-account "Release agent" --permission write',
      ],
      set: ['cld notebooks access set "Product Notes" --user valentin.kolb --permission admin'],
      revoke: ['cld notebooks access revoke "Product Notes" --user valentin.kolb --yes'],
      searchPrincipals: [
        "cld notebooks access search-principals val --kind user,group",
        'cld notebooks access search-principals "Release agent" --kind service_account',
      ],
    },
    allowServiceAccounts: true,
  });

  return defineCliCommands({
    name: "notebooks",
    summary: t({
      en: "Read and write notes by ID or path, and mirror notebooks as Markdown folders.",
      de: "Notizen per ID oder Pfad lesen und schreiben und Notizbücher als Markdown-Ordner spiegeln.",
    }),
    groupSummaries: {
      access: t({ en: "Manage direct access to notebooks", de: "Direkten Zugriff auf Notizbücher verwalten" }),
      [ANNOTATION_COMMAND_GROUP]: t({
        en: "Comment on passages of the text and accept suggestions",
        de: "Textstellen kommentieren und Vorschläge übernehmen",
      }),
      discussion: t({ en: "Discuss a note on its page", de: "Eine Notiz in ihrer Seitendiskussion besprechen" }),
      versions: t({ en: "Inspect and restore note versions", de: "Notizversionen prüfen und wiederherstellen" }),
      attachments: t({ en: "List, download, and delete notebook files", de: "Notizbuch-Dateien auflisten, laden und löschen" }),
      favorites: t({ en: "Keep your favorite notes", de: "Eigene Lieblingsnotizen pflegen" }),
      "api-keys": t({ en: "Manage notebook-bound API keys", de: "API Keys des Notizbuchs verwalten" }),
      properties: t({ en: "Name the properties of a notebook's notes", de: "Die Eigenschaften der Notizen eines Notizbuchs benennen" }),
      "page-templates": t({
        en: "Start notes from page templates and keep a notebook's own templates",
        de: "Notizen aus Seitenvorlagen beginnen und die eigenen Vorlagen eines Notizbuchs pflegen",
      }),
      snapshots: t({ en: "Configure and run S3 snapshots", de: "S3-Snapshots konfigurieren und ausführen" }),
    },
    commands: [
      // ---------- Browse ----------
      command("ls", {
        summary: t({
          en: "List notebooks, or the child notes of a notebook or note",
          de: "Notizbücher oder die Unternotizen eines Notizbuchs oder einer Notiz auflisten",
        }),
        args: {
          scope: arg.optional({
            valueLabel: "notebook[:path]",
            description: t({
              en: "Notebook, <notebook>:<path>, or a mirror folder",
              de: "Notizbuch, <notizbuch>:<pfad> oder ein Spiegelordner",
            }),
          }),
        },
        flags: {
          q: flag.string({ description: t({ en: "Filter notebooks by name", de: "Notizbücher nach Namen filtern" }) }),
          ...pageFlags,
        },
        examples: ["cld notebooks ls", 'cld notebooks ls "Kolb Antik Doku":betrieb', "cld notebooks ls ~/docs-mirror/betrieb"],
        async run({ ctx, args, flags }) {
          if (!args.scope) {
            const payload = await ctx.readJson<Page<Notebook>>(
              await ctx.fetch(withQuery("/api/notebooks", { q: flags.q, page: flags.page, per_page: flags.perPage })),
            );
            printRows(
              ctx,
              { ...payload, data: payload.data.map((notebook) => withCloudResourcePermalink(ctx, "notebooks.notebook", notebook)) },
              payload.data,
              [
                { key: "id", label: "ID" },
                { key: "name", label: t({ en: "NAME", de: "NAME" }) },
                { key: "updatedAt", label: t({ en: "UPDATED", de: "GEÄNDERT" }) },
              ],
            );
            return;
          }
          const scope = await resolveScope(ctx, args.scope);
          const outline = await fetchOutline(ctx, scope.notebook.id);
          const data = buildTree(outline, scope.noteId).map(({ children: _children, ...entry }) => entry);
          const payload = {
            notebook: withCloudResourcePermalink(ctx, "notebooks.notebook", scope.notebook),
            parentId: scope.noteId,
            data: data.map((note) => withCloudResourcePermalink(ctx, "notebooks.note", note)),
          };
          printRows(
            ctx,
            payload,
            data.map((entry) => ({ ...entry, title: entry.hasChildren ? `${entry.title}/` : entry.title })),
            [
              { key: "id", label: "ID" },
              { key: "title", label: t({ en: "TITLE", de: "TITEL" }) },
              { key: "updatedAt", label: t({ en: "UPDATED", de: "GEÄNDERT" }) },
            ],
          );
        },
      }),
      command("tree", {
        summary: t({
          en: "Show the note tree of a notebook or below a note",
          de: "Den Notizbaum eines Notizbuchs oder unter einer Notiz zeigen",
        }),
        args: {
          scope: arg.required({
            valueLabel: "notebook[:path]",
            description: t({
              en: "Notebook, <notebook>:<path>, or a mirror folder",
              de: "Notizbuch, <notizbuch>:<pfad> oder ein Spiegelordner",
            }),
          }),
        },
        async run({ ctx, args }) {
          const scope = await resolveScope(ctx, args.scope);
          const data = buildTree(await fetchOutline(ctx, scope.notebook.id), scope.noteId);
          const linkTree = (nodes: TreeNode[]): (TreeNode & { permalink: string })[] =>
            nodes.map((node) => ({ ...withCloudResourcePermalink(ctx, "notebooks.note", node), children: linkTree(node.children) }));
          if (
            printStructured(ctx, {
              notebook: withCloudResourcePermalink(ctx, "notebooks.notebook", scope.notebook),
              parentId: scope.noteId,
              data: linkTree(data),
            })
          )
            return;
          const print = (nodes: TreeNode[], depth: number) => {
            for (const node of nodes) {
              ctx.print(`${"  ".repeat(depth)}- ${node.title} (${node.id})`);
              print(node.children, depth + 1);
            }
          };
          print(data, 0);
        },
      }),
      command("cat", {
        summary: t({
          en: "Print the live content of a note, including open editors",
          de: "Den aktuellen Inhalt einer Notiz ausgeben, inklusive offener Editoren",
        }),
        description: t({
          en: "Line numbers (--numbered, --blocks, and the block lines and firstLine of --json) are the ones `edit` takes for the same address. For a mirror file they count the lines of the file, so the note starts below its front matter; for a note ID or <notebook>:<path> they count the note lines.",
          de: "Zeilennummern (--numbered, --blocks sowie die Blockzeilen und firstLine von --json) sind die, die `edit` für dieselbe Adresse erwartet. Bei einer Spiegeldatei zählen sie die Zeilen der Datei, die Notiz beginnt also unter ihrem Front Matter; bei einer Notiz-ID oder <notizbuch>:<pfad> zählen sie die Notizzeilen.",
        }),
        args: noteArg,
        flags: {
          numbered: flag.boolean({
            description: t({
              en: "Prefix 1-based line numbers as `edit` takes them for the same address",
              de: "1-basierte Zeilennummern voranstellen, wie `edit` sie für dieselbe Adresse erwartet",
            }),
          }),
          blocks: flag.boolean({
            description: t({
              en: "Print the named block summary instead of the content",
              de: "Statt des Inhalts die benannten Blöcke ausgeben",
            }),
          }),
          block: flag.string({ description: t({ en: "Print one named block body", de: "Den Inhalt eines benannten Blocks ausgeben" }) }),
          type: flag.string({ description: t({ en: "Restrict --block to a block type", de: "--block auf einen Blocktyp einschränken" }) }),
          index: flag.int({
            min: 0,
            description: t({ en: "Select a duplicate --block by 0-based index", de: "Doppelten --block über 0-basierten Index wählen" }),
          }),
        },
        examples: [
          "cld notebooks cat ns98Kq",
          "cld notebooks cat kolb-docs:betrieb/backup --json",
          "cld notebooks cat ~/docs-mirror/betrieb/backup.md --block status",
        ],
        async run({ ctx, args, flags }) {
          const target = await resolveNote(ctx, args.note);
          const note = await ctx.readJson<Note>(await ctx.fetch(noteApi(target, "/content")));
          const content = note.contentMd ?? "";
          const offset = target.mirror ? await mirrorLineOffset(target.mirror.root, target.mirror.entry, content) : 0;
          if (flags.block) {
            const name = flags.block.replace(/^@/, "");
            const matches = findNamedBlocks(content, name, flags.type as NamedBlockType | undefined);
            if (matches.length === 0)
              throw new Error(t({ en: `Named block @${name} was not found.`, de: `Benannter Block @${name} wurde nicht gefunden.` }));
            if (flags.index === undefined && matches.length > 1)
              throw new Error(
                t({
                  en: `@${name} is ambiguous (${matches.length} matches). Pass --index.`,
                  de: `@${name} ist mehrdeutig (${matches.length} Treffer). Übergib --index.`,
                }),
              );
            const block = matches[flags.index ?? 0];
            if (!block)
              throw new Error(t({ en: `@${name} has no index ${flags.index}.`, de: `@${name} hat keinen Index ${flags.index}.` }));
            const body = namedBlockBody(content, block);
            const result = {
              note: withCloudResourcePermalink(ctx, "notebooks.note", {
                id: note.id,
                notebookId: note.notebookId,
                title: note.title,
                updatedAt: note.updatedAt,
              }),
              block: {
                name: block.name,
                type: block.type,
                index: flags.index ?? 0,
                startLine: offset + block.startLine + 1,
                endLine: offset + block.endLine + 1,
                hash: noteBlockHash(content, block),
                content: body,
              },
            };
            if (!printStructured(ctx, result)) ctx.print(body);
            return;
          }
          const blocks = shiftBlockLines(summarizeNoteEditBlocks(content), offset);
          const { contentMd: _contentMd, ...meta } = note;
          const properties = ctx.options.output !== "text" ? await readNoteProperties(ctx, note) : [];
          const lineCount = content.split("\n").length;
          const result = {
            note: withCloudResourcePermalink(ctx, "notebooks.note", meta),
            content,
            contentHash: noteContentHash(content),
            firstLine: offset + 1,
            lineCount,
            properties,
            blocks,
          };
          if (printStructured(ctx, result)) return;
          if (flags.blocks) {
            for (const item of blocks) ctx.print(`@${item.name} ${item.type} ${item.startLine}:${item.endLine} ${item.hash}`);
            return;
          }
          await ctx.write(flags.numbered ? `${formatNumberedLines(content, offset)}\n` : content);
        },
      }),
      command("stat", {
        summary: t({
          en: "Show note or notebook metadata; <notebook>: addresses the notebook",
          de: "Metadaten einer Notiz oder eines Notizbuchs zeigen; <notizbuch>: meint das Notizbuch",
        }),
        args: noteArg,
        async run({ ctx, args }) {
          if (!looksLocal(args.note) && /^[^:]+:\/?$/.test(args.note)) {
            const notebook = await getNotebook(ctx, args.note.slice(0, args.note.indexOf(":")));
            if (!printStructured(ctx, withCloudResourcePermalink(ctx, "notebooks.notebook", notebook))) {
              ctx.print(`${notebook.name} (${notebook.id})`);
              if (notebook.description) ctx.print(notebook.description);
              ctx.print(`${t({ en: "updated", de: "geändert" })}: ${notebook.updatedAt}`);
            }
            return;
          }
          const target = await resolveNote(ctx, args.note);
          const loaded = await loadNote(ctx, target);
          const { contentMd: _contentMd, ...note } = loaded;
          const properties = await readNoteProperties(ctx, loaded);
          const mirrorPath = target.mirror?.entry.path;
          if (
            printStructured(ctx, {
              ...withCloudResourcePermalink(ctx, "notebooks.note", note),
              properties,
              ...(mirrorPath ? { mirrorPath } : {}),
            })
          )
            return;
          ctx.print(`${note.title} (${note.id})`);
          ctx.print(`${t({ en: "notebook", de: "Notizbuch" })}: ${note.notebookId}`);
          ctx.print(`${t({ en: "updated", de: "geändert" })}: ${note.updatedAt}`);
          if (note.lockedAt) ctx.print(`${t({ en: "locked", de: "gesperrt" })}: ${note.lockedAt}`);
          for (const { name, text } of properties) ctx.print(`${name}: ${text}`);
        },
      }),
      command("search", {
        summary: t({ en: "Search notes by text, tags, and time", de: "Notizen nach Text, Tags und Zeit durchsuchen" }),
        args: { query: arg.rest({ valueLabel: "query", description: t({ en: "Search text", de: "Suchtext" }) }) },
        flags: {
          notebook: flag.string({ description: t({ en: "Limit to one notebook", de: "Auf ein Notizbuch beschränken" }) }),
          tags: flag.string({
            aliases: ["tag"],
            description: t({ en: "Comma-separated tags; all must match", de: "Kommagetrennte Tags; alle müssen passen" }),
          }),
          createdAfter: flag.string({
            name: "created-after",
            description: t({ en: "Created at or after this ISO time", de: "Erstellt ab diesem ISO-Zeitpunkt" }),
          }),
          createdBefore: flag.string({
            name: "created-before",
            description: t({ en: "Created at or before this ISO time", de: "Erstellt bis zu diesem ISO-Zeitpunkt" }),
          }),
          updatedAfter: flag.string({
            name: "updated-after",
            description: t({ en: "Updated at or after this ISO time", de: "Geändert ab diesem ISO-Zeitpunkt" }),
          }),
          updatedBefore: flag.string({
            name: "updated-before",
            description: t({ en: "Updated at or before this ISO time", de: "Geändert bis zu diesem ISO-Zeitpunkt" }),
          }),
          ...pageFlags,
        },
        examples: ['cld notebooks search "backup restore" --json', "cld notebooks search --notebook kolb-docs --tags runbook"],
        async run({ ctx, args, flags }) {
          const notebook = flags.notebook ? await resolveNotebookRef(ctx, flags.notebook) : null;
          const payload = await ctx.readJson<Page<{ note: Note; notebook: { id: string; name: string }; snippet: string | null }>>(
            await ctx.fetch(
              withQuery("/api/notebooks/search", {
                q: args.query.join(" ").trim(),
                notebook: notebook?.id,
                tags: flags.tags,
                created_after: flags.createdAfter,
                created_before: flags.createdBefore,
                updated_after: flags.updatedAfter,
                updated_before: flags.updatedBefore,
                page: flags.page,
                per_page: flags.perPage,
              }),
            ),
          );
          printRows(
            ctx,
            {
              ...payload,
              data: payload.data.map((hit) => ({
                ...hit,
                note: withCloudResourcePermalink(ctx, "notebooks.note", hit.note),
                notebook: withCloudResourcePermalink(ctx, "notebooks.notebook", hit.notebook),
              })),
            },
            payload.data.map((hit) => ({
              id: hit.note.id,
              title: hit.note.title,
              notebook: hit.notebook.name,
              snippet: (hit.snippet ?? "")
                .replace(/[\uE000\uE001]/g, "")
                .replace(/\s+/g, " ")
                .slice(0, 120),
            })),
            [
              { key: "id", label: "ID" },
              { key: "title", label: t({ en: "TITLE", de: "TITEL" }) },
              { key: "notebook", label: t({ en: "NOTEBOOK", de: "NOTIZBUCH" }) },
              { key: "snippet", label: t({ en: "MATCH", de: "TREFFER" }) },
            ],
          );
        },
      }),
      command("tags", {
        summary: t({ en: "List tags and how many notes carry them", de: "Tags und ihre Notizanzahl auflisten" }),
        args: notebookArg,
        async run({ ctx, args }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const payload = await ctx.readJson<{ tag: string; count: number }[]>(await ctx.fetch(api(notebook.id, "/tags")));
          printRows(ctx, payload, payload, [
            { key: "tag", label: "TAG" },
            { key: "count", label: t({ en: "NOTES", de: "NOTIZEN" }) },
          ]);
        },
      }),
      command("backlinks", {
        summary: t({ en: "List notes that link to a note", de: "Notizen auflisten, die auf eine Notiz verlinken" }),
        args: noteArg,
        flags: pageFlags,
        async run({ ctx, args, flags }) {
          const target = await resolveNote(ctx, args.note);
          const payload = await ctx.readJson<Page<{ noteId: string; title: string; notebookName: string }>>(
            await ctx.fetch(withQuery(noteApi(target, "/backlinks"), { page: flags.page, per_page: flags.perPage })),
          );
          printRows(
            ctx,
            {
              ...payload,
              data: payload.data.map((note) => ({
                ...note,
                permalink: cloudResourceUrl(ctx, { type: "notebooks.note", id: note.noteId }),
              })),
            },
            payload.data,
            [
              { key: "noteId", label: "ID" },
              { key: "title", label: t({ en: "TITLE", de: "TITEL" }) },
              { key: "notebookName", label: t({ en: "NOTEBOOK", de: "NOTIZBUCH" }) },
            ],
          );
        },
      }),
      command("graph", {
        summary: t({ en: "Print the note link graph as JSON", de: "Den Linkgraphen der Notizen als JSON ausgeben" }),
        args: notebookArg,
        async run({ ctx, args }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const graph = await ctx.readJson<{
            data: {
              nodes: { id: string; title: string; inDegree: number; parentId: string | null; position: number; updatedAt: string }[];
              edges: { source: string; target: string }[];
            };
          }>(await ctx.fetch(api(notebook.id, "/graph")));
          ctx.json({
            ...graph,
            data: { ...graph.data, nodes: graph.data.nodes.map((note) => withCloudResourcePermalink(ctx, "notebooks.note", note)) },
          });
        },
      }),

      // ---------- Write ----------
      command("write", {
        summary: t({
          en: "Replace a note's content, or create the note if it is missing",
          de: "Den Inhalt einer Notiz ersetzen oder die Notiz anlegen, falls sie fehlt",
        }),
        description: t({
          en: "The title is the first # heading; without one, the file name (new notes) or the current title is added as heading. A mirror file is checked against the pulled content hash; elsewhere pass --if-content-hash. Without --from, a mirror file writes itself.",
          de: "Der Titel ist die erste #-Überschrift; fehlt sie, wird der Dateiname (neue Notizen) oder der bisherige Titel als Überschrift ergänzt. Eine Spiegeldatei wird gegen den gepullten Inhalts-Hash geprüft; sonst übergib --if-content-hash. Ohne --from schreibt sich eine Spiegeldatei selbst.",
        }),
        args: noteArg,
        flags: {
          ...inputFlags,
          parents: flag.boolean({
            description: t({
              en: "Create missing parent notes, like mkdir -p",
              de: "Fehlende übergeordnete Notizen anlegen, wie mkdir -p",
            }),
          }),
          ifContentHash: flag.string({
            name: "if-content-hash",
            description: t({ en: "Reject the write if the content changed", de: "Schreiben ablehnen, wenn sich der Inhalt geändert hat" }),
          }),
        },
        examples: [
          "cld notebooks write kolb-docs:betrieb/backup --from backup.md --parents",
          "cld notebooks write ~/docs-mirror/betrieb/backup.md",
          "printf '# Status\\n\\nAll good\\n' | cld notebooks write ns98Kq --from -",
        ],
        async run({ ctx, args, flags }) {
          const destination = await resolveWriteTarget(ctx, args.note);
          const ownFile = destination.kind === "existing" ? destination.target.mirror : destination.mirror;
          const ownPath = destination.kind === "existing" ? destination.target.mirror?.entry.path : destination.mirror?.relPath;
          let source = await readContentSource(flags.from, flags.content);
          const fromOwnFile = source === undefined;
          if (source === undefined) {
            if (!ownFile || !ownPath)
              throw new Error(
                t({
                  en: "Missing content. Pass --from <file|-> or --content <text>.",
                  de: "Inhalt fehlt. Übergib --from <datei|-> oder --content <text>.",
                }),
              );
            source = await readFile(join(ownFile.root, ownPath), "utf8");
          }
          let content = await restoreUploadLinks(
            stripFrontMatter(source),
            flags.from,
            ownFile && ownPath ? { path: ownPath, manifest: ownFile.manifest } : undefined,
          );

          if (destination.kind === "existing") {
            const { target } = destination;
            if (!hasNoteTitleHeading(content)) content = withNoteTitle(content, (await loadNote(ctx, target)).title);
            const response = await ctx
              .readJson<NoteEditResponse>(
                await ctx.fetch(noteApi(target, "/content"), {
                  method: "PATCH",
                  headers: JSON_HEADERS,
                  body: JSON.stringify({
                    operations: [{ kind: "set-content", content }],
                    ifContentHash: flags.ifContentHash ?? target.mirror?.entry.contentHash,
                  }),
                }),
              )
              .catch(rethrowConflict);
            const synced = target.mirror ? await refreshMirror(ctx, target.mirror, response.note.id) : null;
            const mirrorPath = synced ? mirrorPathOf(synced.manifest, response.note.id) : undefined;
            const result = {
              action: response.changed ? "updated" : "unchanged",
              note: withCloudResourcePermalink(ctx, "notebooks.note", response.note),
              contentHash: response.afterHash,
              ...(mirrorPath ? { mirrorPath } : {}),
            };
            if (!printStructured(ctx, result))
              ctx.print(
                `${response.changed ? t({ en: "Updated", de: "Aktualisiert" }) : t({ en: "Unchanged", de: "Unverändert" })} ${mirrorPath ?? response.note.title} (${response.note.id})`,
              );
            return;
          }

          if (!hasNoteTitleHeading(content)) content = withNoteTitle(content, destination.name);
          const note = await ctx
            .readJson<Note>(
              await ctx.fetch(api(destination.notebookId, "/notes"), {
                method: "POST",
                headers: JSON_HEADERS,
                body: JSON.stringify({
                  ...(destination.parentId ? { parentId: destination.parentId } : {}),
                  parentPath: destination.parentPath,
                  createParents: flags.parents,
                  contentMd: content,
                }),
              }),
            )
            .catch((error: unknown) => {
              if (isHttpStatus(error, 404) && !flags.parents)
                throw new Error(
                  `${(error as Error).message} ${t({ en: "Pass --parents to create missing parent notes.", de: "Übergib --parents, um fehlende übergeordnete Notizen anzulegen." })}`,
                );
              throw error;
            });
          let mirrorPath: string | undefined;
          if (destination.mirror) {
            // The uploaded file is now a note; the mirror rewrites it under its canonical name.
            if (fromOwnFile) await unlink(join(destination.mirror.root, destination.mirror.relPath));
            mirrorPath = mirrorPathOf((await refreshMirror(ctx, destination.mirror)).manifest, note.id);
          }
          const result = {
            action: "created",
            note: withCloudResourcePermalink(ctx, "notebooks.note", note),
            contentHash: noteContentHash(note.contentMd ?? content),
            ...(mirrorPath ? { mirrorPath } : {}),
          };
          if (!printStructured(ctx, result))
            ctx.print(
              `${t({ en: "Created", de: "Angelegt" })} ${mirrorPath ?? note.title} (${note.id}) ${cloudResourceUrl(ctx, { type: "notebooks.note", id: note.id })}`,
            );
        },
      }),
      command("edit", {
        summary: t({
          en: "Apply one precise edit: lines, named blocks, append, or prepend",
          de: "Eine präzise Bearbeitung anwenden: Zeilen, benannte Blöcke, anhängen oder voranstellen",
        }),
        description: t({
          en: "Line numbers are 1-based and inclusive and count as `cat --numbered` shows the same address. For a mirror file they are the lines of the file, as an editor or `grep -n` shows them; its front matter cannot be edited. For a note ID or <notebook>:<path> they are the note lines. Through a mirror file, the pulled content hash is the default precondition and local unsaved changes are refused.",
          de: "Zeilennummern sind 1-basiert und inklusiv und zählen wie `cat --numbered` für dieselbe Adresse. Bei einer Spiegeldatei sind es die Zeilen der Datei, wie ein Editor oder `grep -n` sie zeigt; ihr Front Matter lässt sich nicht bearbeiten. Bei einer Notiz-ID oder <notizbuch>:<pfad> sind es die Notizzeilen. Über eine Spiegeldatei ist der gepullte Inhalts-Hash die Standard-Vorbedingung; ungesicherte lokale Änderungen werden abgelehnt.",
        }),
        args: noteArg,
        flags: {
          ...inputFlags,
          replaceLines: flag.string({
            name: "replace-lines",
            valueLabel: "start:end",
            description: t({ en: `Replace a line range${LINES_OF.en}`, de: `Einen Zeilenbereich ersetzen${LINES_OF.de}` }),
          }),
          deleteLines: flag.string({
            name: "delete-lines",
            valueLabel: "start:end",
            description: t({ en: `Delete a line range${LINES_OF.en}`, de: `Einen Zeilenbereich löschen${LINES_OF.de}` }),
          }),
          insertBeforeLine: flag.string({
            name: "insert-before-line",
            valueLabel: "line",
            description: t({ en: `Insert before a line${LINES_OF.en}`, de: `Vor einer Zeile einfügen${LINES_OF.de}` }),
          }),
          insertAfterLine: flag.string({
            name: "insert-after-line",
            valueLabel: "line",
            description: t({ en: `Insert after a line${LINES_OF.en}`, de: `Nach einer Zeile einfügen${LINES_OF.de}` }),
          }),
          replaceBlock: flag.string({
            name: "replace-block",
            valueLabel: "name",
            description: t({ en: "Replace a named block", de: "Einen benannten Block ersetzen" }),
          }),
          appendBlock: flag.string({
            name: "append-block",
            valueLabel: "name",
            description: t({ en: "Append to a named block", de: "An einen benannten Block anhängen" }),
          }),
          prependBlock: flag.string({
            name: "prepend-block",
            valueLabel: "name",
            description: t({ en: "Prepend to a named block", de: "Einem benannten Block voranstellen" }),
          }),
          append: flag.boolean({ description: t({ en: "Append to the note", de: "An die Notiz anhängen" }) }),
          prepend: flag.boolean({ description: t({ en: "Prepend to the note", de: "Der Notiz voranstellen" }) }),
          setProperty: flag.string({
            name: "set-property",
            valueLabel: "name=value",
            description: t({
              en: "Set a property of the note by its name or key; an empty value takes it away. People are given by account or email address, tags by name, links as note://<id> or a web address, several separated by commas",
              de: "Eine Eigenschaft der Notiz über Name oder Schlüssel setzen; ein leerer Wert entfernt sie. Personen über Konto oder E-Mail-Adresse angeben, Tags über den Namen, Links als note://<id> oder Webadresse, mehrere durch Kommas getrennt",
            }),
          }),
          type: flag.string({ description: t({ en: "Restrict the named block type", de: "Den Typ des benannten Blocks einschränken" }) }),
          index: flag.int({
            min: 0,
            description: t({
              en: "Select a duplicate named block by 0-based index",
              de: "Doppelten benannten Block über 0-basierten Index wählen",
            }),
          }),
          includeHandle: flag.boolean({
            name: "include-handle",
            description: t({ en: "Replace the @name handle too", de: "Auch den @name-Anker ersetzen" }),
          }),
          ifUpdatedAt: flag.string({
            name: "if-updated-at",
            description: t({ en: "Reject if updatedAt changed", de: "Ablehnen, wenn sich updatedAt geändert hat" }),
          }),
          ifContentHash: flag.string({
            name: "if-content-hash",
            description: t({ en: "Reject if the content changed", de: "Ablehnen, wenn sich der Inhalt geändert hat" }),
          }),
          ifBlockHash: flag.string({
            name: "if-block-hash",
            description: t({ en: "Reject if the selected block changed", de: "Ablehnen, wenn sich der gewählte Block geändert hat" }),
          }),
          dryRun: flag.boolean({
            name: "dry-run",
            description: t({ en: "Compute the result without saving", de: "Ergebnis berechnen, ohne zu speichern" }),
          }),
        },
        examples: [
          "cld notebooks edit kolb-docs:betrieb/backup --append --content '- [ ] Restore testen'",
          "cld notebooks edit ~/docs-mirror/betrieb/backup.md --replace-lines 8:9 --from fix.md",
          "cld notebooks edit ns98Kq --delete-lines 3:4",
          'cld notebooks edit ns98Kq --set-property "Status=open"',
          'cld notebooks edit ns98Kq --set-property "Owner=mara, jonas@example.com"',
        ],
        async run({ ctx, args, flags }) {
          const target = await resolveNote(ctx, args.note);
          let operation = await buildEditOperation(flags);
          if (target.mirror) {
            const { entry, root } = target.mirror;
            const local = await localFileState(root, entry);
            const lastLine = lastEditLine(operation);
            // File line numbers name note lines only while the file still holds the note content it was pulled with.
            const unmappable = t({
              en: ` Line numbers count the lines of the pulled file, so they cannot be mapped to the note now. Or address the note by ID and take the line numbers from \`cld notebooks cat ${entry.id} --numbered\`.`,
              de: ` Zeilennummern zählen die Zeilen der gepullten Datei und lassen sich jetzt nicht auf die Notiz abbilden. Oder sprich die Notiz über ihre ID an und nimm die Zeilennummern aus \`cld notebooks cat ${entry.id} --numbered\`.`,
            });
            if (local.state === "modified")
              throw new Error(
                t({
                  en: `${entry.path} has local changes. Write the file back first, or pull --force to discard them.`,
                  de: `${entry.path} hat lokale Änderungen. Schreibe die Datei zuerst zurück oder verwirf sie mit pull --force.`,
                }) + (lastLine !== null ? unmappable : ""),
              );
            if (lastLine !== null) {
              if (local.state === "missing")
                throw new Error(
                  t({
                    en: `${entry.path} is missing. Pull first (\`cld notebooks pull ${root}\`).`,
                    de: `${entry.path} fehlt. Führe zuerst \`cld notebooks pull ${root}\` aus.`,
                  }) + unmappable,
                );
              if (flags.ifContentHash !== undefined && flags.ifContentHash !== entry.contentHash)
                throw new Error(
                  t({
                    en: `--if-content-hash differs from the content ${entry.path} was pulled with. Pull first (\`cld notebooks pull ${root}\`).`,
                    de: `--if-content-hash weicht vom Inhalt ab, mit dem ${entry.path} gepullt wurde. Führe zuerst \`cld notebooks pull ${root}\` aus.`,
                  }) + unmappable,
                );
              const text = local.text ?? "";
              const frontMatterLines = frontMatterLineCount(text);
              const mapped = fileLinesToNoteLines(operation, frontMatterLines);
              if (!mapped)
                throw new Error(
                  t({
                    en: `Lines 1-${frontMatterLines} of ${entry.path} are its front matter, which edit cannot change. The note starts at line ${frontMatterLines + 1}.`,
                    de: `Die Zeilen 1-${frontMatterLines} von ${entry.path} sind ihr Front Matter, das edit nicht ändern kann. Die Notiz beginnt in Zeile ${frontMatterLines + 1}.`,
                  }),
                );
              // The clean file holds the pulled note, so its length bounds the range in the numbers the caller used.
              const fileLines = text.split("\n").length;
              if (lastLine > fileLines)
                throw new Error(
                  t({
                    en: `Line ${lastLine} is outside ${entry.path}, which has ${fileLines} lines.`,
                    de: `Zeile ${lastLine} liegt außerhalb von ${entry.path}, die Datei hat ${fileLines} Zeilen.`,
                  }),
                );
              operation = mapped;
            }
          }
          if ("content" in operation)
            operation = {
              ...operation,
              content: await restoreUploadLinks(
                operation.content,
                flags.from,
                target.mirror && { path: target.mirror.entry.path, manifest: target.mirror.manifest },
              ),
            };
          const request = {
            operations: [operation],
            ifUpdatedAt: flags.ifUpdatedAt,
            ifContentHash: flags.ifContentHash ?? target.mirror?.entry.contentHash,
            ifBlockHash: flags.ifBlockHash,
          };
          // Result lines count like the input: through a mirror file, as the file that the edit refreshes shows them.
          const offset = target.mirror ? PULLED_FRONT_MATTER_LINES : 0;
          if (flags.dryRun) {
            const note = await ctx.readJson<Note>(await ctx.fetch(noteApi(target, "/content")));
            if (request.ifUpdatedAt !== undefined && request.ifUpdatedAt !== note.updatedAt)
              rethrowConflict(new Error("409 updatedAt changed"));
            let edit: ReturnType<typeof applyNoteEdits>;
            try {
              edit = applyNoteEdits(note.contentMd ?? "", [await resolvePropertyEdit(ctx, note.notebookId, operation)], {
                ifContentHash: request.ifContentHash,
                ifBlockHash: request.ifBlockHash,
              });
            } catch (error) {
              if (error instanceof Error && "status" in error && error.status === 409) rethrowConflict(new Error(`409 ${error.message}`));
              throw error;
            }
            const { contentMd: _contentMd, ...meta } = note;
            const result = {
              note: withCloudResourcePermalink(ctx, "notebooks.note", meta),
              ...edit,
              firstLine: offset + 1,
              blocks: shiftBlockLines(edit.blocks, offset),
            };
            if (!printStructured(ctx, result)) ctx.print(edit.content);
            return;
          }
          const response = await ctx
            .readJson<NoteEditResponse>(
              await ctx.fetch(noteApi(target, "/content"), { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify(request) }),
            )
            .catch(rethrowConflict);
          const synced = target.mirror ? await refreshMirror(ctx, target.mirror, response.note.id) : null;
          const mirrorPath = synced ? mirrorPathOf(synced.manifest, response.note.id) : undefined;
          const result = {
            ...response,
            note: withCloudResourcePermalink(ctx, "notebooks.note", response.note),
            firstLine: offset + 1,
            blocks: shiftBlockLines(response.blocks, offset),
          };
          if (printStructured(ctx, { ...result, ...(mirrorPath ? { mirrorPath } : {}) })) return;
          ctx.print(
            `${response.changed ? t({ en: "Edited", de: "Bearbeitet" }) : t({ en: "Unchanged", de: "Unverändert" })} ${mirrorPath ?? response.note.title} (${response.note.id})`,
          );
          ctx.print(`${response.beforeHash} -> ${response.afterHash}`);
        },
      }),
      command("preview", {
        summary: t({
          en: "Check query, TOC and chart blocks without saving; diagnostics exit 1",
          de: "Query-, TOC- und Diagrammblöcke ohne Speichern prüfen; Diagnosen beenden mit 1",
        }),
        args: noteArg,
        flags: inputFlags,
        async run({ ctx, args, flags }) {
          const markdown = await readContentSource(flags.from, flags.content);
          const target = await resolveNote(ctx, args.note);
          const payload = await ctx.readJson<{ blocks: unknown[]; headings: unknown[]; diagnostics: { line: number; message: string }[] }>(
            await ctx.fetch(noteApi(target, "/block-preview"), {
              method: "POST",
              headers: JSON_HEADERS,
              body: JSON.stringify(markdown === undefined ? {} : { markdown: stripFrontMatter(markdown) }),
            }),
          );
          if (!printStructured(ctx, payload)) {
            ctx.print(`${payload.blocks.length} blocks, ${payload.headings.length} headings, ${payload.diagnostics.length} diagnostics.`);
            for (const diagnostic of payload.diagnostics) ctx.print(`Line ${diagnostic.line}: ${diagnostic.message}`);
          }
          return payload.diagnostics.length > 0 ? 1 : 0;
        },
      }),
      command("mv", {
        summary: t({ en: "Move, rename, or order a note", de: "Eine Notiz verschieben, umbenennen oder einordnen" }),
        description: t({
          en: "An existing target note becomes the new parent, like `mv file dir/`. Otherwise the last target segment is the new title below its parent. `<notebook>:` moves to the top level. Omit target to place a note with exactly one of --before, --after, --first, --last, or --position (0-based). Placing switches the level to hand order; without placement its order mode stays unchanged.",
          de: "Eine vorhandene Zielnotiz wird die neue übergeordnete Notiz, wie `mv datei ordner/`. Sonst ist das letzte Zielsegment der neue Titel unter dessen übergeordneter Notiz. `<notizbuch>:` verschiebt auf die oberste Ebene. Ohne Ziel genau eine Platzierung angeben: --before, --after, --first, --last oder --position (0-basiert). Einordnen stellt die Ebene auf manuelle Reihenfolge um; ohne Platzierung bleibt der Ordnungsmodus erhalten.",
        }),
        args: {
          ...noteArg,
          target: arg.optional({
            valueLabel: "target",
            description: t({ en: "New parent or new path", de: "Neue übergeordnete Notiz oder neuer Pfad" }),
          }),
        },
        flags: {
          before: flag.string({ valueLabel: "note", description: t({ en: "Place before this note", de: "Vor dieser Notiz einordnen" }) }),
          after: flag.string({ valueLabel: "note", description: t({ en: "Place after this note", de: "Nach dieser Notiz einordnen" }) }),
          first: flag.boolean({ description: t({ en: "Place first in the level", de: "An erster Stelle der Ebene einordnen" }) }),
          last: flag.boolean({ description: t({ en: "Place last in the level", de: "An letzter Stelle der Ebene einordnen" }) }),
          position: flag.int({
            min: 0,
            description: t({ en: "0-based position among the new siblings", de: "0-basierte Position unter den neuen Geschwistern" }),
          }),
        },
        examples: [
          "cld notebooks mv kolb-docs:alt/backup kolb-docs:betrieb",
          "cld notebooks mv kolb-docs:betrieb/backup --after kolb-docs:betrieb/setup",
          "cld notebooks mv ns98Kq --first",
          'cld notebooks mv ns98Kq "kolb-docs:betrieb/Backup und Restore"',
        ],
        async run({ ctx, args, flags }) {
          const placements = [flags.before, flags.after, flags.first || undefined, flags.last || undefined, flags.position].filter(
            (value) => value !== undefined,
          );
          if (placements.length > 1)
            throw new Error(
              t({
                en: "Pass at most one placement: --before, --after, --first, --last, or --position.",
                de: "Gib höchstens eine Platzierung an: --before, --after, --first, --last oder --position.",
              }),
            );
          if (!args.target && placements.length !== 1)
            throw new Error(
              t({
                en: "Without a target, exactly one placement flag is required: --before, --after, --first, --last, or --position.",
                de: "Ohne Ziel ist genau eine Platzierung erforderlich: --before, --after, --first, --last oder --position.",
              }),
            );
          const source = await resolveNote(ctx, args.note);
          const note = await loadNote(ctx, source);
          let before: string | undefined;
          let after: string | undefined;
          const anchorRef = flags.before ?? flags.after;
          if (anchorRef !== undefined) {
            const anchor = await resolveNote(ctx, anchorRef);
            if (anchor.notebookId !== source.notebookId)
              throw new Error(
                t({ en: "The anchor note must be in the same notebook.", de: "Die Ankernotiz muss im selben Notizbuch sein." }),
              );
            if (flags.before !== undefined) before = anchor.noteId;
            else after = anchor.noteId;
          }
          const position = flags.first ? "first" : flags.last ? "last" : flags.position;
          let parentId: string | null | undefined;
          let title: string | undefined;
          if (args.target === undefined) {
            parentId = undefined;
          } else if (!looksLocal(args.target) && NOTE_ID.test(args.target)) {
            const into = await resolveNote(ctx, args.target);
            if (into.notebookId !== source.notebookId)
              throw new Error(
                t({
                  en: "Moving between notebooks is not supported; use cp and rm.",
                  de: "Verschieben zwischen Notizbüchern geht nicht; verwende cp und rm.",
                }),
              );
            parentId = into.noteId;
          } else if (!looksLocal(args.target) && splitNotebookPath(args.target)) {
            const split = splitNotebookPath(args.target)!;
            const notebook = await getNotebook(ctx, split.notebook);
            if (notebook.id !== source.notebookId)
              throw new Error(
                t({
                  en: "Moving between notebooks is not supported; use cp and rm.",
                  de: "Verschieben zwischen Notizbüchern geht nicht; verwende cp und rm.",
                }),
              );
            const segments = split.path
              .split("/")
              .map((segment) => segment.trim())
              .filter(Boolean);
            const into = segments.length
              ? await resolvePath(ctx, notebook.id, split.path).catch((error: unknown) =>
                  isHttpStatus(error, 404) && !split.path.endsWith("/") ? null : Promise.reject(error),
                )
              : null;
            if (into || segments.length === 0) parentId = into?.id ?? null;
            else {
              parentId = segments.length > 1 ? (await resolvePath(ctx, notebook.id, segments.slice(0, -1).join("/"))).id : null;
              title = segments.at(-1);
            }
          } else {
            const mirror = await requireMirror(ctx, args.target);
            if (mirror.manifest.notebook.id !== source.notebookId)
              throw new Error(
                t({
                  en: "Moving between notebooks is not supported; use cp and rm.",
                  de: "Verschieben zwischen Notizbüchern geht nicht; verwende cp und rm.",
                }),
              );
            const into = mirror.relPath ? findManifestNote(mirror.manifest, mirror.relPath) : null;
            if (into || !mirror.relPath) parentId = into?.id ?? null;
            else {
              const dir = dirname(mirror.relPath);
              const folder = dir === "." ? null : findManifestFolder(mirror.manifest, dir);
              if (dir !== "." && !folder)
                throw new Error(t({ en: `${dir} is not a note folder in the mirror.`, de: `${dir} ist kein Notizordner im Spiegel.` }));
              parentId = folder?.id ?? null;
              title = basename(mirror.relPath).replace(/\.md$/, "");
            }
          }
          if (parentId === note.id)
            throw new Error(
              t({ en: "A note cannot be moved into itself.", de: "Eine Notiz kann nicht in sich selbst verschoben werden." }),
            );

          let current = note;
          if (title !== undefined && noteSlug(title) !== noteSlug(note.title)) {
            const content = (await ctx.readJson<Note>(await ctx.fetch(noteApi(source, "/content")))).contentMd ?? "";
            const lines = content.split("\n");
            const line = firstHeadingLine(lines);
            const operation: NoteEditOperation =
              line >= 0
                ? { kind: "replace-lines", startLine: line + 1, endLine: line + 1, content: `# ${title}` }
                : { kind: "prepend", content: `# ${title}\n\n` };
            current = (
              await ctx
                .readJson<NoteEditResponse>(
                  await ctx.fetch(noteApi(source, "/content"), {
                    method: "PATCH",
                    headers: JSON_HEADERS,
                    body: JSON.stringify({ operations: [operation], ifContentHash: noteContentHash(content) }),
                  }),
                )
                .catch(rethrowConflict)
            ).note;
          }
          if ((parentId !== undefined && parentId !== note.parentId) || placements.length > 0)
            current = await ctx.readJson<Note>(
              await ctx.fetch(noteApi(source, "/move"), {
                method: "POST",
                headers: JSON_HEADERS,
                body: JSON.stringify({ parentId, position, before, after }),
              }),
            );
          const synced = source.mirror ? await refreshMirror(ctx, source.mirror) : null;
          const mirrorPath = synced ? mirrorPathOf(synced.manifest, current.id) : undefined;
          if (
            !printStructured(ctx, {
              note: withCloudResourcePermalink(ctx, "notebooks.note", current),
              ...(mirrorPath ? { mirrorPath } : {}),
            })
          )
            ctx.print(`${t({ en: "Moved", de: "Verschoben" })} ${mirrorPath ?? current.title} (${current.id})`);
        },
      }),
      command("cp", {
        summary: t({ en: "Copy a note into another notebook", de: "Eine Notiz in ein anderes Notizbuch kopieren" }),
        args: {
          ...noteArg,
          target: arg.required({
            valueLabel: "notebook[:parent]",
            description: t({ en: "Target notebook and optional parent path", de: "Zielnotizbuch und optionaler übergeordneter Pfad" }),
          }),
        },
        async run({ ctx, args }) {
          const source = await resolveNote(ctx, args.note);
          const scope = await resolveScope(ctx, args.target);
          const copy = await ctx.readJson<Note>(
            await ctx.fetch(noteApi(source, "/copy"), {
              method: "POST",
              headers: JSON_HEADERS,
              body: JSON.stringify({ targetNotebookId: scope.notebook.id, targetParentId: scope.noteId }),
            }),
          );
          if (!printStructured(ctx, withCloudResourcePermalink(ctx, "notebooks.note", copy)))
            ctx.print(
              `${t({ en: "Copied to", de: "Kopiert nach" })} ${scope.notebook.name}: ${copy.title} (${copy.id}) ${cloudResourceUrl(ctx, { type: "notebooks.note", id: copy.id })}`,
            );
        },
      }),
      command("rm", {
        summary: t({ en: "Delete a note and all of its children", de: "Eine Notiz mit allen Unternotizen löschen" }),
        args: noteArg,
        flags: { yes: confirmFlag(t({ en: "Delete without asking", de: "Ohne Nachfrage löschen" })) },
        async run({ ctx, args, flags }) {
          requireConfirmable(flags.yes);
          const target = await resolveNote(ctx, args.note);
          const note = await loadNote(ctx, target);
          await confirm(
            flags.yes,
            t({
              en: `Delete "${note.title}" (${note.id}) and all of its children?`,
              de: `„${note.title}“ (${note.id}) mit allen Unternotizen löschen?`,
            }),
          );
          const payload = await ctx.readJson<MessageResponse>(await ctx.fetch(noteApi(target), { method: "DELETE" }));
          if (target.mirror) await refreshMirror(ctx, target.mirror);
          if (!printStructured(ctx, { deleted: { id: note.id, title: note.title }, message: payload.message }))
            ctx.print(`${t({ en: "Deleted", de: "Gelöscht" })} ${note.title} (${note.id})`);
        },
      }),
      command("lock", {
        summary: t({ en: "Lock a note permanently", de: "Eine Notiz dauerhaft sperren" }),
        args: noteArg,
        flags: { yes: confirmFlag(t({ en: "Lock without asking", de: "Ohne Nachfrage sperren" })) },
        async run({ ctx, args, flags }) {
          requireConfirmable(flags.yes);
          const target = await resolveNote(ctx, args.note);
          const note = await loadNote(ctx, target);
          await confirm(
            flags.yes,
            t({
              en: `Lock "${note.title}" (${note.id}) permanently? This cannot be undone.`,
              de: `„${note.title}“ (${note.id}) dauerhaft sperren? Das lässt sich nicht rückgängig machen.`,
            }),
          );
          const locked = await ctx.readJson<Note>(await ctx.fetch(noteApi(target, "/lock"), { method: "POST" }));
          if (!printStructured(ctx, withCloudResourcePermalink(ctx, "notebooks.note", locked)))
            ctx.print(`${t({ en: "Locked", de: "Gesperrt" })} ${locked.title} (${locked.id})`);
        },
      }),
      command("attach", {
        summary: t({
          en: "Upload a file and print a ready-to-paste Markdown link",
          de: "Eine Datei hochladen und einen einfügefertigen Markdown-Link ausgeben",
        }),
        args: {
          note: arg.required({
            valueLabel: "note",
            description: t({ en: "Note address, or <notebook>: for the notebook", de: "Notizadresse oder <notizbuch>: für das Notizbuch" }),
          }),
          file: arg.required({ valueLabel: "file", description: t({ en: "Local file to upload", de: "Hochzuladende lokale Datei" }) }),
        },
        async run({ ctx, args }) {
          const notebookId =
            !looksLocal(args.note) && /^[^:]+:\/?$/.test(args.note)
              ? (await resolveNotebookRef(ctx, args.note)).id
              : (await resolveNote(ctx, args.note)).notebookId;
          const path = expandHome(args.file);
          const form = new FormData();
          form.append("file", Bun.file(path), basename(path));
          const attachment = await ctx.readJson<Attachment>(
            await ctx.fetch(api(notebookId, "/attachments"), { method: "POST", body: form }),
          );
          const label = attachment.filename.replace(/[[\]]/g, "");
          const markdown = `${attachment.kind === "image" ? "!" : ""}[${label}](attach://${attachment.id})`;
          if (!printStructured(ctx, { attachment, markdown })) ctx.print(markdown);
        },
      }),
      command("pull", {
        summary: t({
          en: "Mirror a notebook into a local folder of Markdown files",
          de: "Ein Notizbuch in einen lokalen Ordner mit Markdown-Dateien spiegeln",
        }),
        description: t({
          en: "Only changed notes are downloaded; renamed, moved, and deleted notes follow, and so do links to them. Local changes are never discarded: such files only move with their note and have their links to moved notes updated; they are listed and pull exits 1. --force discards them. An existing mirror can be pulled with just its folder.",
          de: "Nur geänderte Notizen werden geladen; umbenannte, verschobene und gelöschte Notizen folgen, ebenso Links auf sie. Lokale Änderungen werden nie verworfen: Solche Dateien wandern nur mit ihrer Notiz mit, und ihre Links auf verschobene Notizen werden angepasst; sie werden aufgelistet und pull endet mit 1. --force verwirft sie. Ein vorhandener Spiegel lässt sich nur mit seinem Ordner pullen.",
        }),
        args: {
          first: arg.required({
            valueLabel: "notebook|dir",
            description: t({
              en: "Notebook, or the folder of an existing mirror",
              de: "Notizbuch oder der Ordner eines vorhandenen Spiegels",
            }),
          }),
          dir: arg.optional({ valueLabel: "dir", description: t({ en: "Mirror folder", de: "Spiegelordner" }) }),
        },
        flags: {
          force: flag.boolean({
            description: t({
              en: "Overwrite and delete files with local changes",
              de: "Dateien mit lokalen Änderungen überschreiben und löschen",
            }),
          }),
        },
        examples: ['cld notebooks pull "Kolb Antik Doku" ~/docs-mirror', "cld notebooks pull ~/docs-mirror"],
        run: ({ ctx, args, flags }) =>
          args.dir ? pullNotebook(ctx, args.first, args.dir, flags.force) : pullNotebook(ctx, undefined, args.first, flags.force),
      }),

      // ---------- Notebooks ----------
      command("create", {
        summary: t({
          en: "Create an empty notebook, or one from a template",
          de: "Ein leeres Notizbuch anlegen oder eines aus einer Vorlage",
        }),
        args: { name: arg.required({ description: t({ en: "Notebook name", de: "Name des Notizbuchs" }) }) },
        flags: {
          description: flag.string({ description: t({ en: "Description", de: "Beschreibung" }) }),
          icon: flag.string({ description: t({ en: "Icon", de: "Symbol" }) }),
          template: flag.string({
            description: t({
              en: "Start from a built-in template (see `templates`)",
              de: "Mit einer eingebauten Vorlage beginnen (siehe `templates`)",
            }),
          }),
        },
        async run({ ctx, args, flags }) {
          const notebook = flags.template
            ? await ctx.readJson<Notebook>(
                await ctx.fetch(`/api/notebooks/templates/${encodeURIComponent(flags.template)}`, {
                  method: "POST",
                  headers: JSON_HEADERS,
                  body: JSON.stringify({ name: args.name }),
                }),
              )
            : await ctx.readJson<Notebook>(
                await ctx.fetch("/api/notebooks", {
                  method: "POST",
                  headers: JSON_HEADERS,
                  body: JSON.stringify({ name: args.name, description: flags.description, icon: flags.icon, welcomeNote: false }),
                }),
              );
          if (!printStructured(ctx, withCloudResourcePermalink(ctx, "notebooks.notebook", notebook)))
            ctx.print(
              `${t({ en: "Created", de: "Angelegt" })} ${notebook.name} (${notebook.id}) ${cloudResourceUrl(ctx, { type: "notebooks.notebook", id: notebook.id })}`,
            );
        },
      }),
      command("templates", {
        summary: t({ en: "List built-in notebook templates", de: "Eingebaute Notizbuchvorlagen auflisten" }),
        async run({ ctx }) {
          const payload = await ctx.readJson<Array<{ id: string; name: string; description: string }>>(
            await ctx.fetch("/api/notebooks/templates"),
          );
          printRows(ctx, payload, payload, [
            { key: "id", label: "ID" },
            { key: "name", label: t({ en: "NAME", de: "NAME" }) },
            { key: "description", label: t({ en: "DESCRIPTION", de: "BESCHREIBUNG" }) },
          ]);
        },
      }),
      command("update", {
        summary: t({ en: "Change notebook settings", de: "Notizbuch-Einstellungen ändern" }),
        args: notebookArg,
        flags: {
          name: flag.string({ description: t({ en: "Name", de: "Name" }) }),
          description: flag.string({ description: t({ en: "Description", de: "Beschreibung" }) }),
          clearDescription: flag.boolean({
            name: "clear-description",
            description: t({ en: "Remove the description", de: "Beschreibung entfernen" }),
          }),
          icon: flag.string({ description: t({ en: "Icon", de: "Symbol" }) }),
          clearIcon: flag.boolean({ name: "clear-icon", description: t({ en: "Remove the icon", de: "Symbol entfernen" }) }),
          homepage: flag.string({ description: t({ en: "Homepage note address", de: "Adresse der Startseiten-Notiz" }) }),
          clearHomepage: flag.boolean({
            name: "clear-homepage",
            description: t({ en: "Remove the homepage", de: "Startseite entfernen" }),
          }),
          defaultNoteTitleTemplate: flag.string({
            name: "default-note-title-template",
            description: t({ en: "Liquid template for the H1 of new empty notes", de: "Liquid-Vorlage für die H1 neuer leerer Notizen" }),
          }),
          defaultPresentationMode: flag.enum(PRESENTATION_MODES, {
            name: "default-presentation-mode",
            description: t({ en: "Default view for editors and admins", de: "Standardansicht für Bearbeitende und Admins" }),
          }),
          noteDeletePermission: flag.enum(NOTE_DELETE_PERMISSIONS, {
            name: "note-delete-permission",
            description: t({
              en: "Who may delete and lock notes: write (everyone who can write) or admin (admins only)",
              de: "Wer Notizen löschen und sperren darf: write (alle mit Schreibrechten) oder admin (nur Admins)",
            }),
          }),
        },
        async run({ ctx, args, flags }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const body: Record<string, unknown> = {};
          if (flags.name !== undefined) body.name = flags.name;
          if (flags.description !== undefined || flags.clearDescription) body.description = flags.description ?? null;
          if (flags.icon !== undefined || flags.clearIcon) body.icon = flags.icon ?? null;
          if (flags.homepage !== undefined || flags.clearHomepage) {
            const home = flags.homepage ? await resolveNote(ctx, flags.homepage) : null;
            if (home && home.notebookId !== notebook.id)
              throw new Error(
                t({ en: "The homepage must be a note of this notebook.", de: "Die Startseite muss eine Notiz dieses Notizbuchs sein." }),
              );
            body.homepageNoteId = home?.noteId ?? null;
          }
          if (flags.defaultNoteTitleTemplate !== undefined) body.defaultNoteTitleTemplate = flags.defaultNoteTitleTemplate;
          if (flags.defaultPresentationMode !== undefined) body.defaultPresentationMode = flags.defaultPresentationMode;
          if (flags.noteDeletePermission !== undefined) body.noteDeletePermission = flags.noteDeletePermission;
          if (Object.keys(body).length === 0) throw new Error(t({ en: "No settings to change.", de: "Keine Einstellungen zu ändern." }));
          const updated = await ctx.readJson<Notebook>(
            await ctx.fetch(api(notebook.id), { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify(body) }),
          );
          if (!printStructured(ctx, withCloudResourcePermalink(ctx, "notebooks.notebook", updated)))
            ctx.print(`${t({ en: "Updated", de: "Aktualisiert" })} ${updated.name} (${updated.id})`);
        },
      }),
      command("delete", {
        summary: t({ en: "Delete a notebook and all of its content", de: "Ein Notizbuch mit allen Inhalten löschen" }),
        args: notebookArg,
        flags: { yes: confirmFlag(t({ en: "Delete without asking", de: "Ohne Nachfrage löschen" })) },
        async run({ ctx, args, flags }) {
          requireConfirmable(flags.yes);
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          await confirm(
            flags.yes,
            t({
              en: `Delete the notebook "${notebook.name}" (${notebook.id}) and all notes?`,
              de: `Das Notizbuch „${notebook.name}“ (${notebook.id}) mit allen Notizen löschen?`,
            }),
          );
          const payload = await ctx.readJson<MessageResponse>(await ctx.fetch(api(notebook.id), { method: "DELETE" }));
          if (!printStructured(ctx, payload)) ctx.print(payload.message);
        },
      }),
      command("export", {
        summary: t({ en: "Export a notebook as a portable ZIP archive", de: "Ein Notizbuch als portables ZIP-Archiv exportieren" }),
        args: notebookArg,
        flags: { out: flag.string({ description: t({ en: "Destination ZIP path", de: "Ziel-ZIP-Pfad" }) }) },
        async run({ ctx, args, flags }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const output = expandHome(flags.out ?? `${notebook.name.replace(/[^a-zA-Z0-9._-]+/g, "-")}.zip`);
          const response = await ctx.fetch(api(notebook.id, "/export.zip"));
          if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
          await Bun.write(output, response);
          if (
            !printStructured(ctx, {
              notebook: withCloudResourcePermalink(ctx, "notebooks.notebook", { id: notebook.id, name: notebook.name }),
              output,
            })
          )
            ctx.print(`${t({ en: "Exported to", de: "Exportiert nach" })} ${output}`);
        },
      }),

      // ---------- Passage comments ----------
      command(annotationCommand("list"), {
        summary: t({ en: "List comments on the text with source positions", de: "Kommentare zum Text mit Quelltextpositionen auflisten" }),
        args: noteArg,
        flags: {
          state: flag.string({
            description: t({
              en: "Thread state: open, resolved, accepted or all (default)",
              de: "Kommentarstatus: open, resolved, accepted oder all (Standard)",
            }),
          }),
          author: flag.string({ description: t({ en: "Root author UUID or me", de: "UUID des Hauptautors oder me" }) }),
          cursor: flag.string({ description: t({ en: "nextCursor from the previous page", de: "nextCursor der vorherigen Seite" }) }),
          limit: flag.int({
            min: 1,
            max: 30,
            description: t({ en: "Comments or replies per page (default 30)", de: "Kommentare oder Antworten pro Seite (Standard 30)" }),
          }),
          annotation: flag.string({
            description: t({ en: "Read one comment by its annotation ID", de: "Einen Kommentar anhand seiner Annotation-ID lesen" }),
          }),
          replies: flag.boolean({
            description: t({ en: "Page replies of --annotation", de: "Antworten von --annotation seitenweise lesen" }),
          }),
        },
        async run({ ctx, args, flags }) {
          if (flags.replies && !flags.annotation)
            throw new Error(t({ en: "--replies requires --annotation", de: "--replies benötigt --annotation" }));
          const target = await resolveNote(ctx, args.note);
          const suffix = flags.annotation ? `/${encodeURIComponent(flags.annotation)}${flags.replies ? "/replies" : ""}` : "";
          const payload = await ctx.readJson<
            AnnotationProjection | Annotation | { items: Annotation["replies"]; nextCursor: string | null }
          >(
            await ctx.fetch(
              withQuery(annotationApi(target, suffix), {
                cursor: flags.cursor,
                limit: flags.limit,
                ...(!flags.annotation ? { state: flags.state, author: flags.author } : {}),
              }),
            ),
          );
          if (printStructured(ctx, payload)) return;
          if ("text" in payload) {
            for (const item of payload.items.toSorted((a, b) => a.from - b.from || a.id.localeCompare(b.id)))
              ctx.print(formatAnnotationThread(item, ctx));
            if (payload.nextCursor) ctx.print(`--cursor ${payload.nextCursor}`);
          } else if ("items" in payload) {
            for (const item of payload.items) ctx.print(formatAnnotationReply(item, ctx));
            if (payload.nextCursor) ctx.print(`--cursor ${payload.nextCursor}`);
          } else ctx.print(formatAnnotationThread(payload, ctx));
        },
      }),
      command(annotationCommand("show"), {
        summary: t({ en: "Show a full passage thread by ID", de: "Vollständigen Textstellenthread anhand der ID anzeigen" }),
        args: { annotation: arg.required({ valueLabel: "thread-id", description: t({ en: "Comment ID", de: "Kommentar-ID" }) }) },
        flags: {},
        async run({ ctx, args }) {
          const item = await readAnnotationThread(ctx, args.annotation);
          if (!printStructured(ctx, item)) ctx.print(formatAnnotationThread(item, ctx));
        },
      }),
      command(annotationCommand("add"), {
        summary: t({ en: "Comment on a selected passage", de: "Eine ausgewählte Textstelle kommentieren" }),
        args: noteArg,
        flags: {
          ...inputFlags,
          // --quote and --idempotency-key are checked in run, so that a page discussion post sent here
          // gets a pointer to `discussion add` before any other missing flag.
          quote: flag.string({
            description: t({
              en: "Required. Exact selected Markdown (up to 2,000 characters)",
              de: "Erforderlich. Exakter ausgewählter Markdown-Text (höchstens 2.000 Zeichen)",
            }),
          }),
          prefix: flag.string({
            description: t({ en: "Up to 32 characters immediately before the quote", de: "Bis zu 32 Zeichen direkt vor dem Zitat" }),
          }),
          suffix: flag.string({
            description: t({ en: "Up to 32 characters immediately after the quote", de: "Bis zu 32 Zeichen direkt nach dem Zitat" }),
          }),
          occurrence: flag.int({
            min: 1,
            description: t({ en: "1-based occurrence of the exact quote", de: "Vorkommen des exakten Zitats, ab 1 gezählt" }),
          }),
          offsetHint: flag.int({
            name: "offset-hint",
            min: 0,
            description: t({
              en: "UTF-16 offset in the note Markdown, excluding mirror front matter",
              de: "UTF-16-Offset im Markdown der Notiz, ohne Spiegel-Frontmatter",
            }),
          }),
          suggestion: flag.string({
            description: t({
              en: "Replacement passage; an empty string suggests deletion",
              de: "Ersatztext; eine leere Zeichenfolge schlägt Löschen vor",
            }),
          }),
          suggestionFrom: flag.string({
            name: "suggestion-from",
            description: t({ en: "Read replacement from file or stdin (-)", de: "Ersatztext aus Datei oder Standardeingabe (-) lesen" }),
          }),
          idempotencyKey: flag.string({
            name: "idempotency-key",
            description: t({
              en: "Required. Stable key reused for retries of this comment",
              de: "Erforderlich. Stabiler Schlüssel für Wiederholungen dieses Kommentars",
            }),
          }),
        },
        async run({ ctx, args, flags }) {
          if (flags.quote === undefined)
            throw new Error(
              t({
                en: `${annotationCommand("add")} comments on a passage of the text and needs --quote. To post to the page discussion, use \`cld notebooks discussion add ${args.note} --content …\`.`,
                de: `${annotationCommand("add")} kommentiert eine Textstelle und braucht --quote. Für einen Beitrag zur Seitendiskussion: \`cld notebooks discussion add ${args.note} --content …\`.`,
              }),
            );
          if (flags.idempotencyKey === undefined) throw new Error("Missing required flag --idempotency-key.");
          if (flags.from === "-" && flags.suggestionFrom === "-")
            throw new Error(
              t({ en: "Read stdin for either body or suggestion", de: "Standardeingabe für Kommentar oder Vorschlag wählen" }),
            );
          const suggestion = await readContentSource(flags.suggestionFrom, flags.suggestion);
          const target = await resolveNote(ctx, args.note);
          const body = (await readContentSource(flags.from, flags.content)) ?? "";
          const payload = await ctx.readJson<Annotation>(
            await ctx.fetch(annotationApi(target), {
              method: "POST",
              headers: JSON_HEADERS,
              body: JSON.stringify({
                body,
                quote: flags.quote,
                prefix: flags.prefix ?? "",
                suffix: flags.suffix ?? "",
                offsetHint: flags.offsetHint,
                occurrence: flags.occurrence,
                suggestion,
                idempotencyKey: flags.idempotencyKey,
              }),
            }),
          );
          if (!printStructured(ctx, withCloudResourcePermalink(ctx, "notebooks.annotation", payload)))
            ctx.print(`${payload.id} ${cloudResourceUrl(ctx, { type: "notebooks.annotation", id: payload.id })}`);
        },
      }),
      command(annotationCommand("reply"), {
        summary: t({ en: "Reply to a comment", de: "Auf einen Kommentar antworten" }),
        description: t(ANNOTATION_AGENT_HELP),
        args: {
          ...noteArg,
          annotation: arg.required({
            valueLabel: "annotation-id",
            description: t({
              en: `Comment ID from ${ANNOTATION_COMMAND_GROUP} list`,
              de: `Kommentar-ID aus ${ANNOTATION_COMMAND_GROUP} list`,
            }),
          }),
        },
        flags: {
          ...inputFlags,
          suggestion: flag.string({
            description: t({ en: "Replacement passage; empty means deletion", de: "Ersatztext; leer bedeutet Löschen" }),
          }),
          suggestionFrom: flag.string({
            name: "suggestion-from",
            description: t({ en: "Read replacement from file or stdin (-)", de: "Ersatztext aus Datei oder Standardeingabe (-) lesen" }),
          }),
          idempotencyKey: flag.string({
            name: "idempotency-key",
            required: true,
            description: t({ en: "Stable key for retrying this reply", de: "Stabiler Schlüssel zum Wiederholen dieser Antwort" }),
          }),
        },
        async run({ ctx, args, flags }) {
          if (flags.from === "-" && flags.suggestionFrom === "-")
            throw new Error(
              t({ en: "Read stdin for either body or suggestion", de: "Standardeingabe für Kommentar oder Vorschlag wählen" }),
            );
          const suggestion = await readContentSource(flags.suggestionFrom, flags.suggestion);
          const target = await resolveNote(ctx, args.note);
          const body = (await readContentSource(flags.from, flags.content)) ?? "";
          const payload = await ctx.readJson<{ id: string }>(
            await ctx.fetch(annotationApi(target, `/${encodeURIComponent(args.annotation)}/replies`), {
              method: "POST",
              headers: JSON_HEADERS,
              body: JSON.stringify({ body, suggestion, idempotencyKey: flags.idempotencyKey }),
            }),
          );
          if (!printStructured(ctx, payload)) ctx.print(payload.id);
        },
      }),
      command(annotationCommand("edit"), {
        summary: t({ en: "Edit your recent comment or reply", de: "Eigenen neuen Kommentar oder eigene Antwort bearbeiten" }),
        args: {
          ...noteArg,
          annotation: arg.required({ valueLabel: "annotation-id", description: t({ en: "Comment ID", de: "Kommentar-ID" }) }),
        },
        flags: {
          ...inputFlags,
          reply: flag.string({
            description: t({ en: "Reply ID; omit to edit the root", de: "Antwort-ID; ohne Angabe den Hauptkommentar bearbeiten" }),
          }),
          suggestion: flag.string({
            description: t({ en: "Replacement suggestion; omit to keep it", de: "Änderungsvorschlag; ohne Angabe beibehalten" }),
          }),
          removeSuggestion: flag.boolean({
            name: "remove-suggestion",
            description: t({ en: "Remove the replacement suggestion", de: "Änderungsvorschlag entfernen" }),
          }),
        },
        async run({ ctx, args, flags }) {
          if (flags.suggestion !== undefined && flags.removeSuggestion)
            throw new Error(t({ en: "Choose --suggestion or --remove-suggestion", de: "--suggestion oder --remove-suggestion wählen" }));
          const target = await resolveNote(ctx, args.note);
          const body = await requireContent(flags.from, flags.content);
          const payload = await ctx.readJson<{ id: string }>(
            await ctx.fetch(
              annotationApi(
                target,
                `/${encodeURIComponent(args.annotation)}${flags.reply ? `/replies/${encodeURIComponent(flags.reply)}` : ""}`,
              ),
              {
                method: "PATCH",
                headers: JSON_HEADERS,
                body: JSON.stringify({ body, suggestion: flags.removeSuggestion ? null : flags.suggestion }),
              },
            ),
          );
          if (!printStructured(ctx, payload)) ctx.print(payload.id);
        },
      }),
      command(annotationCommand("delete"), {
        summary: t({ en: "Delete your recent comment or reply", de: "Eigenen neuen Kommentar oder eigene Antwort löschen" }),
        args: {
          ...noteArg,
          annotation: arg.required({ valueLabel: "annotation-id", description: t({ en: "Comment ID", de: "Kommentar-ID" }) }),
        },
        flags: {
          reply: flag.string({
            description: t({ en: "Reply ID; omit for the root comment", de: "Antwort-ID; ohne Angabe der Hauptkommentar" }),
          }),
          yes: confirmFlag(t({ en: "Confirm this change", de: "Diese Änderung bestätigen" })),
        },
        async run({ ctx, args, flags }) {
          requireConfirmable(flags.yes);
          await confirm(
            flags.yes,
            t({ en: "Delete your recent comment or reply?", de: "Eigenen neuen Kommentar oder eigene Antwort löschen?" }),
          );
          const target = await resolveNote(ctx, args.note);
          const payload = await ctx.readJson<{ id: string }>(
            await ctx.fetch(
              annotationApi(
                target,
                `/${encodeURIComponent(args.annotation)}${flags.reply ? `/replies/${encodeURIComponent(flags.reply)}` : ""}`,
              ),
              { method: "DELETE" },
            ),
          );
          if (!printStructured(ctx, payload)) ctx.print(payload.id);
        },
      }),
      command(annotationCommand("restore"), {
        summary: t({
          en: "Restore your recent deleted comment or reply",
          de: "Eigenen gelöschten Kommentar oder eigene Antwort wiederherstellen",
        }),
        args: {
          ...noteArg,
          annotation: arg.required({ valueLabel: "annotation-id", description: t({ en: "Comment ID", de: "Kommentar-ID" }) }),
        },
        flags: {
          reply: flag.string({
            description: t({ en: "Reply ID; omit for the root comment", de: "Antwort-ID; ohne Angabe der Hauptkommentar" }),
          }),
        },
        async run({ ctx, args, flags }) {
          const target = await resolveNote(ctx, args.note);
          const payload = await ctx.readJson<{ id: string }>(
            await ctx.fetch(
              annotationApi(
                target,
                `/${encodeURIComponent(args.annotation)}${flags.reply ? `/replies/${encodeURIComponent(flags.reply)}` : ""}/restore`,
              ),
              { method: "POST" },
            ),
          );
          if (!printStructured(ctx, payload)) ctx.print(payload.id);
        },
      }),
      command(annotationCommand("reject"), {
        summary: t({
          en: "Reject or reopen a suggestion without changing text",
          de: "Vorschlag ohne Textänderung ablehnen oder wieder öffnen",
        }),
        args: {
          ...noteArg,
          annotation: arg.required({ valueLabel: "thread-id", description: t({ en: "Comment ID", de: "Kommentar-ID" }) }),
        },
        flags: {
          reply: flag.string({
            description: t({ en: "Reply suggestion ID; omit for root", de: "Antwortvorschlags-ID; ohne Angabe Hauptvorschlag" }),
          }),
          undo: flag.boolean({ description: t({ en: "Reopen a rejected suggestion", de: "Abgelehnten Vorschlag wieder öffnen" }) }),
        },
        async run({ ctx, args, flags }) {
          const target = await resolveNote(ctx, args.note);
          const payload = await ctx.readJson<{ id: string }>(
            await ctx.fetch(annotationApi(target, `/${encodeURIComponent(args.annotation)}/reject`), {
              method: "POST",
              headers: JSON_HEADERS,
              body: JSON.stringify({ replyId: flags.reply, rejected: !flags.undo }),
            }),
          );
          if (!printStructured(ctx, payload)) ctx.print(payload.id);
        },
      }),
      command(annotationCommand("resolve"), {
        summary: t({ en: "Resolve a comment", de: "Kommentar erledigen" }),
        args: {
          ...noteArg,
          annotation: arg.required({ valueLabel: "annotation-id", description: t({ en: "Comment ID", de: "Kommentar-ID" }) }),
        },
        flags: {},
        async run({ ctx, args, flags }) {
          const target = await resolveNote(ctx, args.note);
          const payload = await ctx.readJson<{ id: string }>(
            await ctx.fetch(annotationApi(target, `/${encodeURIComponent(args.annotation)}/resolve`), {
              method: "POST",
              headers: JSON_HEADERS,
              body: JSON.stringify({ resolved: true }),
            }),
          );
          if (!printStructured(ctx, payload)) ctx.print(payload.id);
        },
      }),
      command(annotationCommand("reopen"), {
        summary: t({ en: "Reopen a comment", de: "Kommentar wieder öffnen" }),
        args: {
          ...noteArg,
          annotation: arg.required({ valueLabel: "annotation-id", description: t({ en: "Comment ID", de: "Kommentar-ID" }) }),
        },
        flags: {},
        async run({ ctx, args, flags }) {
          const target = await resolveNote(ctx, args.note);
          const payload = await ctx.readJson<{ id: string }>(
            await ctx.fetch(annotationApi(target, `/${encodeURIComponent(args.annotation)}/resolve`), {
              method: "POST",
              headers: JSON_HEADERS,
              body: JSON.stringify({ resolved: false }),
            }),
          );
          if (!printStructured(ctx, payload)) ctx.print(payload.id);
        },
      }),
      command(annotationCommand("accept"), {
        summary: t({ en: "Accept a passage suggestion", de: "Änderungsvorschlag übernehmen" }),
        description: t(ANNOTATION_AGENT_HELP),
        args: {
          ...noteArg,
          annotation: arg.required({ valueLabel: "annotation-id", description: t({ en: "Comment ID", de: "Kommentar-ID" }) }),
        },
        flags: {
          reply: flag.string({ description: t({ en: "Accept this reply suggestion", de: "Diesen Antwortvorschlag übernehmen" }) }),
          yes: confirmFlag(t({ en: "Confirm this change", de: "Diese Änderung bestätigen" })),
          operationId: flag.string({
            name: "operation-id",
            required: true,
            description: t({
              en: "Stable operation UUID; reuse after an uncertain outcome",
              de: "Stabile Vorgangs-UUID; bei unklarem Ergebnis erneut verwenden",
            }),
          }),
          expectedText: flag.string({
            name: "expected-text",
            description: t({
              en: "Expected current passage; defaults to quote on accept",
              de: "Erwartete aktuelle Textstelle; beim Übernehmen standardmäßig das Zitat",
            }),
          }),
        },
        async run({ ctx, args, flags }) {
          requireConfirmable(flags.yes);
          await confirm(flags.yes, t({ en: "Accept a passage suggestion?", de: "Änderungsvorschlag übernehmen?" }));
          const target = await resolveNote(ctx, args.note);
          const payload = await ctx.readJson<{ id: string }>(
            await ctx.fetch(annotationApi(target, `/${encodeURIComponent(args.annotation)}/accept`), {
              method: "POST",
              headers: JSON_HEADERS,
              body: JSON.stringify({ operationId: flags.operationId, expectedText: flags.expectedText, replyId: flags.reply }),
            }),
          );
          if (!printStructured(ctx, payload)) ctx.print(payload.id);
        },
      }),
      command(annotationCommand("undo"), {
        summary: t({ en: "Undo an accepted suggestion", de: "Übernommenen Vorschlag rückgängig machen" }),
        args: {
          ...noteArg,
          annotation: arg.required({ valueLabel: "annotation-id", description: t({ en: "Comment ID", de: "Kommentar-ID" }) }),
        },
        flags: {
          yes: confirmFlag(t({ en: "Confirm this change", de: "Diese Änderung bestätigen" })),
          operationId: flag.string({
            name: "operation-id",
            required: true,
            description: t({
              en: "Stable operation UUID; reuse after an uncertain outcome",
              de: "Stabile Vorgangs-UUID; bei unklarem Ergebnis erneut verwenden",
            }),
          }),
          expectedText: flag.string({
            name: "expected-text",
            description: t({
              en: "Expected current passage; defaults to quote on accept",
              de: "Erwartete aktuelle Textstelle; beim Übernehmen standardmäßig das Zitat",
            }),
          }),
        },
        async run({ ctx, args, flags }) {
          requireConfirmable(flags.yes);
          await confirm(flags.yes, t({ en: "Undo an accepted suggestion?", de: "Übernommenen Vorschlag rückgängig machen?" }));
          const target = await resolveNote(ctx, args.note);
          const payload = await ctx.readJson<{ id: string }>(
            await ctx.fetch(annotationApi(target, `/${encodeURIComponent(args.annotation)}/undo-accept`), {
              method: "POST",
              headers: JSON_HEADERS,
              body: JSON.stringify({ operationId: flags.operationId, expectedText: flags.expectedText }),
            }),
          );
          if (!printStructured(ctx, payload)) ctx.print(payload.id);
        },
      }),

      // ---------- Sub-resources ----------
      command("discussion list", {
        summary: t({ en: "List the page discussion of a note", de: "Die Seitendiskussion einer Notiz auflisten" }),
        args: noteArg,
        flags: pageFlags,
        async run({ ctx, args, flags }) {
          const target = await resolveNote(ctx, args.note);
          const payload = await ctx.readJson<{
            items: Array<{ id: string; authorDisplayName: string; content: string; createdAt: string }>;
          }>(await ctx.fetch(withQuery(noteApi(target, "/comments/page"), { page: flags.page, per_page: flags.perPage })));
          printRows(
            ctx,
            { ...payload, items: payload.items.map((comment) => withCloudResourcePermalink(ctx, "notebooks.comment", comment)) },
            payload.items.map((item) => ({ ...item, content: item.content.replace(/\s+/g, " ").slice(0, 120) })),
            [
              { key: "id", label: "ID" },
              { key: "authorDisplayName", label: t({ en: "AUTHOR", de: "AUTOR" }) },
              { key: "content", label: t({ en: "COMMENT", de: "KOMMENTAR" }) },
              { key: "createdAt", label: t({ en: "CREATED", de: "ERSTELLT" }) },
            ],
          );
        },
      }),
      command("discussion add", {
        summary: t({ en: "Add a Markdown post to the page discussion", de: "Einen Markdown-Beitrag zur Seitendiskussion hinzufügen" }),
        args: noteArg,
        flags: inputFlags,
        async run({ ctx, args, flags }) {
          const target = await resolveNote(ctx, args.note);
          const content = await requireContent(flags.from, flags.content);
          const comment = await ctx.readJson<{ id: string }>(
            await ctx.fetch(noteApi(target, "/comments"), { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ content }) }),
          );
          if (!printStructured(ctx, withCloudResourcePermalink(ctx, "notebooks.comment", comment)))
            ctx.print(
              `${t({ en: "Added post", de: "Beitrag hinzugefügt" })} ${comment.id} ${cloudResourceUrl(ctx, { type: "notebooks.comment", id: comment.id })}`,
            );
        },
      }),
      command("discussion update", {
        summary: t({ en: "Change your recent discussion post", de: "Eigenen neuen Diskussionsbeitrag ändern" }),
        args: { ...noteArg, comment: arg.required({ valueLabel: "post-id", description: t({ en: "Post ID", de: "Beitrags-ID" }) }) },
        flags: inputFlags,
        async run({ ctx, args, flags }) {
          const target = await resolveNote(ctx, args.note);
          const content = await requireContent(flags.from, flags.content);
          const comment = await ctx.readJson<{ id: string }>(
            await ctx.fetch(noteApi(target, `/comments/${encodeURIComponent(args.comment)}`), {
              method: "PATCH",
              headers: JSON_HEADERS,
              body: JSON.stringify({ content }),
            }),
          );
          if (!printStructured(ctx, withCloudResourcePermalink(ctx, "notebooks.comment", comment)))
            ctx.print(`${t({ en: "Updated post", de: "Beitrag geändert" })} ${comment.id}`);
        },
      }),
      command("discussion delete", {
        summary: t({ en: "Delete your recent discussion post", de: "Eigenen neuen Diskussionsbeitrag löschen" }),
        args: { ...noteArg, comment: arg.required({ valueLabel: "post-id", description: t({ en: "Post ID", de: "Beitrags-ID" }) }) },
        flags: { yes: confirmFlag(t({ en: "Delete without asking", de: "Ohne Nachfrage löschen" })) },
        async run({ ctx, args, flags }) {
          requireConfirmable(flags.yes);
          const target = await resolveNote(ctx, args.note);
          await confirm(flags.yes, t({ en: `Delete post ${args.comment}?`, de: `Beitrag ${args.comment} löschen?` }));
          const payload = await ctx.readJson<MessageResponse>(
            await ctx.fetch(noteApi(target, `/comments/${encodeURIComponent(args.comment)}`), { method: "DELETE" }),
          );
          if (!printStructured(ctx, payload)) ctx.print(payload.message);
        },
      }),
      command("versions list", {
        summary: t({ en: "List versions of a note", de: "Versionen einer Notiz auflisten" }),
        args: noteArg,
        flags: pageFlags,
        async run({ ctx, args, flags }) {
          const target = await resolveNote(ctx, args.note);
          const payload = await ctx.readJson<Page<{ id: string; createdAt: string }>>(
            await ctx.fetch(withQuery(noteApi(target, "/versions"), { page: flags.page, per_page: flags.perPage })),
          );
          printRows(ctx, payload, payload.data, [
            { key: "id", label: "ID" },
            { key: "createdAt", label: t({ en: "CREATED", de: "ERSTELLT" }) },
          ]);
        },
      }),
      command("versions cat", {
        summary: t({ en: "Print the content of one version", de: "Den Inhalt einer Version ausgeben" }),
        args: { ...noteArg, version: arg.required({ valueLabel: "version-id", description: t({ en: "Version ID", de: "Versions-ID" }) }) },
        async run({ ctx, args }) {
          const target = await resolveNote(ctx, args.note);
          const version = await ctx.readJson<{ id: string; createdAt: string; contentMd: string | null }>(
            await ctx.fetch(noteApi(target, `/versions/${encodeURIComponent(args.version)}/content`)),
          );
          if (!printStructured(ctx, { id: version.id, createdAt: version.createdAt, content: version.contentMd ?? "" }))
            await ctx.write(version.contentMd ?? "");
        },
      }),
      command("versions restore", {
        summary: t({
          en: "Restore a version into an existing empty note",
          de: "Eine Version in eine vorhandene leere Notiz wiederherstellen",
        }),
        args: { ...noteArg, version: arg.required({ valueLabel: "version-id", description: t({ en: "Version ID", de: "Versions-ID" }) }) },
        flags: { into: flag.string({ required: true, description: t({ en: "Empty target note", de: "Leere Zielnotiz" }) }) },
        async run({ ctx, args, flags }) {
          const source = await resolveNote(ctx, args.note);
          const target = await resolveNote(ctx, flags.into!);
          const version = await ctx.readJson<{ yjsSnapshot: string }>(
            await ctx.fetch(noteApi(source, `/versions/${encodeURIComponent(args.version)}/content`)),
          );
          const restored = await ctx.readJson<Note>(
            await ctx.fetch(noteApi(target, "/restore"), {
              method: "POST",
              headers: JSON_HEADERS,
              body: JSON.stringify({ yjsSnapshot: version.yjsSnapshot }),
            }),
          );
          if (!printStructured(ctx, withCloudResourcePermalink(ctx, "notebooks.note", restored)))
            ctx.print(`${t({ en: "Restored into", de: "Wiederhergestellt in" })} ${restored.title} (${restored.id})`);
        },
      }),
      command("attachments list", {
        summary: t({ en: "List notebook attachments", de: "Anhänge eines Notizbuchs auflisten" }),
        args: notebookArg,
        async run({ ctx, args }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const payload = await ctx.readJson<Attachment[]>(await ctx.fetch(api(notebook.id, "/attachments")));
          printRows(ctx, payload, payload, [
            { key: "id", label: "ID" },
            { key: "filename", label: t({ en: "FILE", de: "DATEI" }) },
            { key: "mimeType", label: t({ en: "TYPE", de: "TYP" }) },
            { key: "sizeBytes", label: "BYTES" },
          ]);
        },
      }),
      command("attachments download", {
        summary: t({ en: "Download an attachment", de: "Einen Anhang herunterladen" }),
        args: {
          ...notebookArg,
          attachment: arg.required({ valueLabel: "attachment-id", description: t({ en: "Attachment ID", de: "Anhang-ID" }) }),
        },
        flags: { out: flag.string({ description: t({ en: "Destination path", de: "Zielpfad" }) }) },
        async run({ ctx, args, flags }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const meta = await ctx.readJson<Attachment>(
            await ctx.fetch(api(notebook.id, `/attachments/${encodeURIComponent(args.attachment)}`)),
          );
          const output = expandHome(flags.out ?? meta.filename);
          const response = await ctx.fetch(api(notebook.id, `/attachments/${encodeURIComponent(meta.id)}/content`));
          if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
          await Bun.write(output, response);
          if (!printStructured(ctx, { attachment: meta, output })) ctx.print(`${t({ en: "Saved", de: "Gespeichert" })} ${output}`);
        },
      }),
      command("attachments delete", {
        summary: t({
          en: "Delete an attachment; shows how many notes use it",
          de: "Einen Anhang löschen; zeigt, wie viele Notizen ihn nutzen",
        }),
        args: {
          ...notebookArg,
          attachment: arg.required({ valueLabel: "attachment-id", description: t({ en: "Attachment ID", de: "Anhang-ID" }) }),
        },
        flags: { yes: confirmFlag(t({ en: "Delete without asking", de: "Ohne Nachfrage löschen" })) },
        async run({ ctx, args, flags }) {
          requireConfirmable(flags.yes);
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const usage = await ctx.readJson<{ count: number }>(
            await ctx.fetch(api(notebook.id, `/attachments/${encodeURIComponent(args.attachment)}/usage`)),
          );
          await confirm(
            flags.yes,
            t({
              en: `Delete attachment ${args.attachment}? ${usage.count} notes link to it.`,
              de: `Anhang ${args.attachment} löschen? ${usage.count} Notizen verlinken ihn.`,
            }),
          );
          const payload = await ctx.readJson<MessageResponse>(
            await ctx.fetch(api(notebook.id, `/attachments/${encodeURIComponent(args.attachment)}`), { method: "DELETE" }),
          );
          if (!printStructured(ctx, { ...payload, linkedNotes: usage.count })) ctx.print(payload.message);
        },
      }),
      command("favorites list", {
        summary: t({ en: "List your favorite notes in a notebook", de: "Eigene Lieblingsnotizen eines Notizbuchs auflisten" }),
        args: notebookArg,
        async run({ ctx, args }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const payload = await ctx.readJson<{ noteId: string; createdAt: string }[]>(await ctx.fetch(api(notebook.id, "/favorites")));
          printRows(
            ctx,
            payload.map((note) => ({ ...note, permalink: cloudResourceUrl(ctx, { type: "notebooks.note", id: note.noteId }) })),
            payload,
            [
              { key: "noteId", label: "ID" },
              { key: "createdAt", label: t({ en: "ADDED", de: "HINZUGEFÜGT" }) },
            ],
          );
        },
      }),
      ...(["add", "remove"] as const).map((action) =>
        command(`favorites ${action}`, {
          summary:
            action === "add"
              ? t({ en: "Add a note to your favorites", de: "Eine Notiz zu den Favoriten hinzufügen" })
              : t({ en: "Remove a note from your favorites", de: "Eine Notiz aus den Favoriten entfernen" }),
          args: noteArg,
          async run({ ctx, args }) {
            const target = await resolveNote(ctx, args.note);
            const payload = await ctx.readJson<{ favorite: boolean }>(
              await ctx.fetch(noteApi(target, "/favorite"), {
                method: "PUT",
                headers: JSON_HEADERS,
                body: JSON.stringify({ favorite: action === "add" }),
              }),
            );
            if (!printStructured(ctx, { noteId: target.noteId, ...payload })) ctx.print(`${payload.favorite ? "★" : "☆"} ${target.noteId}`);
          },
        }),
      ),
      command("properties list", {
        summary: t({
          en: "List the properties that the notes of a notebook can have",
          de: "Die Eigenschaften auflisten, die die Notizen eines Notizbuchs haben können",
        }),
        args: notebookArg,
        examples: ['cld notebooks properties list "Team"'],
        async run({ ctx, args }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const properties = await listProperties(ctx, notebook.id);
          printRows(
            ctx,
            properties,
            properties.map((property) => ({ ...property, kind: kindName(property.kind) })),
            [
              { key: "key", label: t({ en: "KEY", de: "SCHLÜSSEL" }) },
              { key: "name", label: t({ en: "NAME", de: "NAME" }) },
              { key: "kind", label: t({ en: "KIND", de: "ART" }) },
            ],
          );
        },
      }),
      command("properties create", {
        summary: t({
          en: "Add a property to a notebook; no note changes",
          de: "Einem Notizbuch eine Eigenschaft hinzufügen; keine Notiz ändert sich",
        }),
        args: { ...notebookArg, name: arg.required({ valueLabel: "name", description: t({ en: "Its name", de: "Ihr Name" }) }) },
        flags: {
          kind: flag.enum(PROPERTY_KINDS, {
            default: "text",
            description: t({
              en: "Kind of its values; created, updated, backlinks, links, files and tasks fill themselves and cannot be set",
              de: "Art ihrer Werte; created, updated, backlinks, links, files und tasks füllen sich von selbst und lassen sich nicht setzen",
            }),
          }),
        },
        examples: [
          'cld notebooks properties create "Team" Status',
          'cld notebooks properties create "Team" "Due date" --kind date',
          'cld notebooks properties create "Team" Owner --kind person',
        ],
        async run({ ctx, args, flags }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const property = await ctx.readJson<NoteProperty>(
            await ctx.fetch(api(notebook.id, "/properties"), {
              method: "POST",
              headers: JSON_HEADERS,
              body: JSON.stringify({ name: args.name, kind: flags.kind }),
            }),
          );
          if (!printStructured(ctx, property)) ctx.print(`${t({ en: "Created", de: "Angelegt" })} ${property.name} (${property.key})`);
        },
      }),
      command("properties change", {
        summary: t({
          en: "Give a property another name or kind in every note of the notebook",
          de: "Einer Eigenschaft in allen Notizen des Notizbuchs einen anderen Namen oder eine andere Art geben",
        }),
        description: t({
          en: "The key and the values in the notes stay. A value that does not fit a new kind is shown as it is written and marked; before such a change the command names the number of notes and asks.",
          de: "Der Schlüssel und die Werte in den Notizen bleiben. Ein Wert, der nicht zur neuen Art passt, erscheint so, wie er dasteht, und wird markiert; vor einer solchen Änderung nennt der Befehl die Zahl der Notizen und fragt nach.",
        }),
        args: propertyArgs,
        flags: {
          name: flag.string({ description: t({ en: "New name", de: "Neuer Name" }) }),
          kind: flag.enum(PROPERTY_KINDS, { description: t({ en: "New kind of its values", de: "Neue Art ihrer Werte" }) }),
          yes: confirmFlag(t({ en: "Change the kind without asking", de: "Die Art ohne Nachfrage ändern" })),
        },
        examples: [
          'cld notebooks properties change "Team" Status --name State',
          'cld notebooks properties change "Team" due-date --kind date',
        ],
        async run({ ctx, args, flags }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const property = await resolveProperty(ctx, notebook.id, args.property);
          const { kind } = flags;
          if (flags.name === undefined && kind === undefined)
            throw new Error(t({ en: "Pass --name, --kind, or both.", de: "Übergib --name, --kind oder beides." }));
          if (kind && kind !== property.kind) {
            const { unfit } = await propertyUsage(ctx, notebook.id, property.key, kind);
            if (unfit > 0) {
              requireConfirmable(flags.yes);
              await confirm(
                flags.yes,
                t({
                  en: `Change ${property.name} to ${kindName(kind)}? ${unfit === 1 ? "1 note has" : `${unfit} notes have`} a value that does not fit; it stays and is marked.`,
                  de: `${property.name} in ${kindName(kind)} ändern? ${unfit === 1 ? "1 Notiz hat" : `${unfit} Notizen haben`} einen Wert, der nicht passt; er bleibt und wird markiert.`,
                }),
              );
            }
          }
          const changed = await ctx.readJson<NoteProperty>(
            await ctx.fetch(propertyApi(notebook.id, property.key), {
              method: "PATCH",
              headers: JSON_HEADERS,
              body: JSON.stringify({ name: flags.name, kind }),
            }),
          );
          if (!printStructured(ctx, changed))
            ctx.print(`${t({ en: "Changed", de: "Geändert" })} ${changed.name} (${changed.key}, ${kindName(changed.kind)})`);
        },
      }),
      command("properties delete", {
        summary: t({
          en: "Delete a property; the values stay in the text of the notes",
          de: "Eine Eigenschaft löschen; die Werte bleiben im Text der Notizen",
        }),
        args: propertyArgs,
        flags: { yes: confirmFlag(t({ en: "Delete without asking", de: "Ohne Nachfrage löschen" })) },
        examples: ['cld notebooks properties delete "Team" Status --yes'],
        async run({ ctx, args, flags }) {
          requireConfirmable(flags.yes);
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const property = await resolveProperty(ctx, notebook.id, args.property);
          const { notes } = await propertyUsage(ctx, notebook.id, property.key);
          await confirm(
            flags.yes,
            t({
              en: `Delete ${property.name}? ${notes === 1 ? "1 note has" : `${notes} notes have`} a value in it. The values stay in their text and show again when a property with this name is created later.`,
              de: `${property.name} löschen? ${notes === 1 ? "1 Notiz hat" : `${notes} Notizen haben`} einen Wert darin. Die Werte bleiben in ihrem Text und erscheinen wieder, wenn später eine Eigenschaft mit diesem Namen angelegt wird.`,
            }),
          );
          const removed = await ctx.readJson<NoteProperty>(await ctx.fetch(propertyApi(notebook.id, property.key), { method: "DELETE" }));
          if (!printStructured(ctx, removed)) ctx.print(`${t({ en: "Deleted", de: "Gelöscht" })} ${removed.name} (${removed.key})`);
        },
      }),
      command("page-templates list", {
        summary: t({
          en: "List a notebook's page templates: its own ones, then the built-in ones",
          de: "Die Seitenvorlagen eines Notizbuchs auflisten: zuerst die eigenen, dann die eingebauten",
        }),
        args: notebookArg,
        examples: ['cld notebooks page-templates list "Team"'],
        async run({ ctx, args }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const payload = await listPageTemplates(ctx, notebook.id);
          printRows(
            ctx,
            payload,
            payload.map((template) => ({
              ...template,
              kind: template.builtIn ? t({ en: "built-in", de: "eingebaut" }) : t({ en: "own", de: "eigene" }),
            })),
            [
              { key: "id", label: "ID" },
              { key: "name", label: t({ en: "NAME", de: "NAME" }) },
              { key: "kind", label: t({ en: "KIND", de: "ART" }) },
            ],
          );
        },
      }),
      command("page-templates use", {
        summary: t({ en: "Create a note from a page template", de: "Eine Notiz aus einer Seitenvorlage anlegen" }),
        description: t({
          en: "{{date}} becomes today as YYYY-MM-DD in your time zone and {{author}} your name. Needs write access to the notebook.",
          de: "{{date}} wird zum heutigen Datum als JJJJ-MM-TT in deiner Zeitzone und {{author}} zu deinem Namen. Braucht Schreibzugriff auf das Notizbuch.",
        }),
        args: {
          ...notebookArg,
          template: arg.required({
            valueLabel: "template",
            description: t({ en: "Template ID or exact name", de: "Vorlagen-ID oder exakter Name" }),
          }),
        },
        flags: {
          parent: flag.string({
            valueLabel: "note",
            description: t({ en: "Create it below this note of the notebook", de: "Unter dieser Notiz des Notizbuchs anlegen" }),
          }),
        },
        examples: [
          'cld notebooks page-templates use "Team" meeting-notes',
          'cld notebooks page-templates use "Team" "Weekly" --parent ns98Kq',
        ],
        async run({ ctx, args, flags }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const template = await resolvePageTemplate(ctx, notebook.id, args.template);
          const parent = flags.parent ? await resolveNote(ctx, flags.parent) : null;
          const note = await ctx.readJson<Note>(
            await ctx.fetch(api(notebook.id, "/notes"), {
              method: "POST",
              headers: JSON_HEADERS,
              body: JSON.stringify({ templateId: template.id, ...(parent ? { parentId: parent.noteId } : {}) }),
            }),
          );
          if (!printStructured(ctx, withCloudResourcePermalink(ctx, "notebooks.note", note)))
            ctx.print(
              `${t({ en: "Created", de: "Angelegt" })} ${note.title} (${note.id}) ${cloudResourceUrl(ctx, { type: "notebooks.note", id: note.id })}`,
            );
        },
      }),
      command("page-templates save", {
        summary: t({
          en: "Save a note's current text as a template of its notebook",
          de: "Den aktuellen Text einer Notiz als Vorlage ihres Notizbuchs speichern",
        }),
        description: t({
          en: "Write {{date}} or {{author}} in the note where new notes should get the date or the name. Names are unique per notebook, ignoring case.",
          de: "Schreibe {{date}} oder {{author}} in die Notiz, wo neue Notizen das Datum oder den Namen bekommen sollen. Namen sind je Notizbuch eindeutig, ohne Groß- und Kleinschreibung.",
        }),
        args: { ...noteArg, name: arg.required({ valueLabel: "name", description: t({ en: "Template name", de: "Name der Vorlage" }) }) },
        flags: {
          replace: flag.boolean({
            description: t({
              en: "Replace the text of the notebook's template with this name",
              de: "Den Text der Vorlage mit diesem Namen ersetzen",
            }),
          }),
        },
        examples: [
          'cld notebooks page-templates save ns98Kq "Weekly"',
          'cld notebooks page-templates save "Team":weekly "Weekly" --replace',
        ],
        async run({ ctx, args, flags }) {
          const target = await resolveNote(ctx, args.note);
          const existing = flags.replace
            ? (await listPageTemplates(ctx, target.notebookId)).find(
                (template) => !template.builtIn && templateNameKey(template.name) === templateNameKey(args.name),
              )
            : undefined;
          const template = existing
            ? await ctx.readJson<PageTemplate>(
                await ctx.fetch(api(target.notebookId, `/page-templates/${encodeURIComponent(existing.id)}`), {
                  method: "PATCH",
                  headers: JSON_HEADERS,
                  body: JSON.stringify({ noteId: target.noteId }),
                }),
              )
            : await ctx
                .readJson<PageTemplate>(
                  await ctx.fetch(api(target.notebookId, "/page-templates"), {
                    method: "POST",
                    headers: JSON_HEADERS,
                    body: JSON.stringify({ name: args.name, noteId: target.noteId }),
                  }),
                )
                .catch((error: unknown) => {
                  if (isHttpStatus(error, 409) && !flags.replace)
                    throw new Error(
                      `${(error as Error).message} ${t({ en: "Pass --replace to replace its text.", de: "Übergib --replace, um ihren Text zu ersetzen." })}`,
                    );
                  throw error;
                });
          if (!printStructured(ctx, template))
            ctx.print(
              `${existing ? t({ en: "Replaced", de: "Ersetzt" }) : t({ en: "Saved", de: "Gespeichert" })} ${template.name} (${template.id})`,
            );
        },
      }),
      command("page-templates rename", {
        summary: t({ en: "Rename one of a notebook's own templates", de: "Eine eigene Vorlage eines Notizbuchs umbenennen" }),
        args: {
          ...notebookArg,
          template: arg.required({
            valueLabel: "template",
            description: t({ en: "Template ID or exact name", de: "Vorlagen-ID oder exakter Name" }),
          }),
          name: arg.required({ valueLabel: "new-name", description: t({ en: "New name", de: "Neuer Name" }) }),
        },
        examples: ['cld notebooks page-templates rename "Team" "Weekly" "Weekly sync"'],
        async run({ ctx, args }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const template = await resolvePageTemplate(ctx, notebook.id, args.template);
          const renamed = await ctx.readJson<PageTemplate>(
            await ctx.fetch(api(notebook.id, `/page-templates/${encodeURIComponent(template.id)}`), {
              method: "PATCH",
              headers: JSON_HEADERS,
              body: JSON.stringify({ name: args.name }),
            }),
          );
          if (!printStructured(ctx, renamed)) ctx.print(`${t({ en: "Renamed", de: "Umbenannt" })} ${renamed.name} (${renamed.id})`);
        },
      }),
      command("page-templates delete", {
        summary: t({ en: "Delete one of a notebook's own templates", de: "Eine eigene Vorlage eines Notizbuchs löschen" }),
        description: t({ en: "Notes made from it stay as they are.", de: "Notizen, die daraus entstanden sind, bleiben, wie sie sind." }),
        args: {
          ...notebookArg,
          template: arg.required({
            valueLabel: "template",
            description: t({ en: "Template ID or exact name", de: "Vorlagen-ID oder exakter Name" }),
          }),
        },
        flags: { yes: confirmFlag(t({ en: "Delete without asking", de: "Ohne Nachfrage löschen" })) },
        examples: ['cld notebooks page-templates delete "Team" "Weekly" --yes'],
        async run({ ctx, args, flags }) {
          requireConfirmable(flags.yes);
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const template = await resolvePageTemplate(ctx, notebook.id, args.template);
          await confirm(flags.yes, t({ en: `Delete template ${template.name}?`, de: `Vorlage ${template.name} löschen?` }));
          const payload = await ctx.readJson<MessageResponse>(
            await ctx.fetch(api(notebook.id, `/page-templates/${encodeURIComponent(template.id)}`), { method: "DELETE" }),
          );
          if (!printStructured(ctx, payload)) ctx.print(payload.message);
        },
      }),
      command("api-keys list", {
        summary: t({ en: "List notebook-bound API keys", de: "API Keys des Notizbuchs auflisten" }),
        args: notebookArg,
        async run({ ctx, args }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const payload = await ctx.readJson<{ items: Array<Record<string, unknown>> }>(await ctx.fetch(api(notebook.id, "/api-keys")));
          printRows(ctx, payload, payload.items, [
            { key: "id", label: "ID" },
            { key: "name", label: t({ en: "NAME", de: "NAME" }) },
            { key: "permission", label: t({ en: "PERMISSION", de: "RECHT" }) },
            { key: "lastUsedAt", label: t({ en: "LAST USED", de: "ZULETZT GENUTZT" }) },
          ]);
        },
      }),
      command("api-keys create", {
        summary: t({
          en: "Create a notebook-bound API key; the token is shown once",
          de: "Einen API Key des Notizbuchs anlegen; er wird nur einmal gezeigt",
        }),
        args: { ...notebookArg, name: arg.required({ description: t({ en: "Key name", de: "Name des API Keys" }) }) },
        flags: {
          permission: flag.enum(["read", "write", "admin"], { default: "read", description: t({ en: "Permission", de: "Recht" }) }),
          expiresAt: flag.string({
            name: "expires-at",
            description: t({ en: "Optional ISO expiry time", de: "Optionaler ISO-Ablaufzeitpunkt" }),
          }),
        },
        async run({ ctx, args, flags }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const payload = await ctx.readJson<{ credential: { id: string; name: string }; token: string }>(
            await ctx.fetch(api(notebook.id, "/api-keys"), {
              method: "POST",
              headers: JSON_HEADERS,
              body: JSON.stringify({ name: args.name, permission: flags.permission, expiresAt: flags.expiresAt ?? null }),
            }),
          );
          if (!printStructured(ctx, payload)) {
            ctx.print(`${t({ en: "Created", de: "Angelegt" })} ${payload.credential.name} (${payload.credential.id})`);
            ctx.print(payload.token);
          }
        },
      }),
      command("api-keys revoke", {
        summary: t({ en: "Revoke a notebook API key", de: "Einen API Key des Notizbuchs widerrufen" }),
        args: { ...notebookArg, key: arg.required({ valueLabel: "key-id", description: t({ en: "API key ID", de: "ID des API Keys" }) }) },
        flags: { yes: confirmFlag(t({ en: "Revoke without asking", de: "Ohne Nachfrage widerrufen" })) },
        async run({ ctx, args, flags }) {
          requireConfirmable(flags.yes);
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          await confirm(flags.yes, t({ en: `Revoke API key ${args.key}?`, de: `API Key ${args.key} widerrufen?` }));
          const payload = await ctx.readJson<MessageResponse>(
            await ctx.fetch(api(notebook.id, `/api-keys/${encodeURIComponent(args.key)}`), { method: "DELETE" }),
          );
          if (!printStructured(ctx, payload)) ctx.print(payload.message);
        },
      }),
      command("snapshots show", {
        summary: t({
          en: "Show the S3 snapshot settings (secrets redacted)",
          de: "S3-Snapshot-Einstellungen zeigen (Geheimnisse ausgeblendet)",
        }),
        args: notebookArg,
        async run({ ctx, args }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          ctx.json(await ctx.readJson<unknown>(await ctx.fetch(api(notebook.id, "/snapshots/config"))));
        },
      }),
      command("snapshots set", {
        summary: t({ en: "Change the S3 snapshot settings", de: "S3-Snapshot-Einstellungen ändern" }),
        args: notebookArg,
        flags: {
          enabled: flag.enum(["true", "false"], {
            description: t({ en: "Enable or disable snapshots", de: "Snapshots ein- oder ausschalten" }),
          }),
          endpoint: flag.string({ description: "S3 endpoint" }),
          region: flag.string({ description: "S3 region" }),
          bucket: flag.string({ description: "S3 bucket" }),
          accessKeyId: flag.string({ name: "access-key-id", description: "S3 access key ID" }),
          secretAccessKey: flag.string({ name: "secret-access-key", description: "S3 secret access key" }),
        },
        async run({ ctx, args, flags }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const current = await ctx.readJson<{ enabled: boolean }>(await ctx.fetch(api(notebook.id, "/snapshots/config")));
          ctx.json(
            await ctx.readJson<unknown>(
              await ctx.fetch(api(notebook.id, "/snapshots/config"), {
                method: "PUT",
                headers: JSON_HEADERS,
                body: JSON.stringify({
                  enabled: flags.enabled === undefined ? current.enabled : flags.enabled === "true",
                  endpoint: flags.endpoint,
                  region: flags.region,
                  bucket: flags.bucket,
                  accessKeyId: flags.accessKeyId,
                  secretAccessKey: flags.secretAccessKey,
                }),
              }),
            ),
          );
        },
      }),
      command("snapshots logs", {
        summary: t({ en: "List recent snapshot runs", de: "Letzte Snapshot-Läufe auflisten" }),
        args: notebookArg,
        async run({ ctx, args }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          const payload = await ctx.readJson<Array<Record<string, unknown>>>(await ctx.fetch(api(notebook.id, "/snapshots/logs")));
          printRows(ctx, payload, payload, [
            { key: "createdAt", label: t({ en: "TIME", de: "ZEIT" }) },
            { key: "level", label: "LEVEL" },
            { key: "message", label: t({ en: "MESSAGE", de: "MELDUNG" }) },
          ]);
        },
      }),
      command("snapshots run", {
        summary: t({ en: "Run an S3 snapshot now", de: "Jetzt einen S3-Snapshot ausführen" }),
        args: notebookArg,
        async run({ ctx, args }) {
          const notebook = await resolveNotebookRef(ctx, args.notebook);
          ctx.json(await ctx.readJson<unknown>(await ctx.fetch(api(notebook.id, "/snapshots/run"), { method: "POST" })));
        },
      }),
      ...notebookAccessCommands,
    ],
  });
}

const module = notebooksCommands();
export default {
  ...module,
  help: (locale?: string) => notebooksCommands(locale).help!(),
  run: (ctx: CloudCliContext) => notebooksCommands(ctx.options.locale).run(ctx),
};
