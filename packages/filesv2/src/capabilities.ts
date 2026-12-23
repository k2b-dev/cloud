import type { BlockView } from "@k2b/cloud/blocks";
import {
  CAPABILITY_MAX_RESULT_BYTES,
  type CapabilityExecutionContext,
  CloudResourceReaderViewSchema,
  type CloudResourceView,
  defineCapabilities,
  UniversalSearchDataSchema,
  type UniversalSearchInput,
  UniversalSearchInputSchema,
} from "@k2b/cloud/contracts";
import { coreSettings } from "@k2b/cloud/services";
import { FilegateError } from "@k2b/filegate";
import { dates, err, fail, fileIcons, ok } from "@k2b/stdlib";
import { z } from "zod";
import { activityQueries } from "./activity-capabilities";
import { apiError } from "./api/api-error";
import { errorMessage } from "./api/messages";
import { filesEvents } from "./app-events";
import { filesCapabilityMessages } from "./capability-messages";
import { filesCapabilityPresentation } from "./capability-presentation";
import { type BaseSummary, type DirectoryResult, type FileEntry, SEARCH_WORD_LIMIT, type SearchResult } from "./contracts";
import { entryRef } from "./data/references";
import { discussionQueries } from "./discussion-capabilities";
import { markdownRevision } from "./document-assets";
import { entryPictureKind } from "./entry-picture";
import { fileActions, fileQueries } from "./file-capabilities";
import { capabilityCall } from "./files-call";
import { baseLabel } from "./frontend/base-label";
import { browserMessages } from "./frontend/browser-messages";
import { filesUrl } from "./frontend/urls";
import { ENTRY_TYPE, FOLDER_TYPE } from "./resource-ref";
import { FilesError, filesService } from "./service";
import { templateService } from "./service/templates";

const EntryReadInputSchema = z
  .object({ id: z.string().min(1).max(512).describe("Entry ID from a filesv2.entry ref or search result.") })
  .strict();
const UserCreatedDataSchema = z.object({ userId: z.uuid(), provider: z.enum(["local", "ipa"]) }).strict();
const EntryDataSchema = z.object({
  id: z.string(),
  base: z.object({ id: z.string(), name: z.string(), area: z.enum(["cloud", "freeipa"]) }),
  path: z.string(),
  name: z.string(),
  directory: z.boolean(),
  size: z.number(),
  modified: z.string(),
  revision: z.string().optional(),
  href: z.string(),
  view: CloudResourceReaderViewSchema.required({ container: true }),
});
/** Global search fans out over every accessible base; the count of bases is the user's own membership, not user input. */
const SEARCH_BASE_LIMIT = 10;
/** Filegate admits two searches per root at once. */
const SEARCH_CONCURRENCY = 2;
const parent = (path: string) => path.split("/").slice(0, -1).join("/");
const entryHref = (baseId: string, path: string, directory: boolean) =>
  directory ? filesUrl(baseId, path) : filesUrl(baseId, parent(path), null, path);

/** A storage as Files names it for the person: "Personal" or the group, never the account's identifier. */
const storageLabel = (base: Parameters<typeof baseLabel>[0], locale: string) =>
  baseLabel(base, browserMessages.resolve([locale]).t, locale);

const entrySearchView = (base: BaseSummary, entry: FileEntry, id: string, context: CapabilityExecutionContext): CloudResourceView => {
  const folder = parent(entry.path);
  const storage = storageLabel(base, context.locale);
  const location = `${storage}${folder ? ` / ${folder}` : ""}`;
  const href = entryHref(base.id, entry.path, entry.directory);
  return {
    ref: { type: ENTRY_TYPE, id },
    tag: "file",
    title: entry.name,
    preview: location.slice(0, 2000),
    location:
      location
        .replace(/[\r\n]+/g, " ")
        .trim()
        .slice(0, 200) || undefined,
    icon: `ti ${fileIcons.getFileIcon({ name: entry.name, type: entry.directory ? "directory" : "file" })}`,
    priority: entry.directory ? 5 : 6,
    metadata: [{ label: filesCapabilityMessages(context.locale).storage, value: storage }],
    links: [{ rel: "open", href: href.length <= 2048 ? href : `/app/filesv2/ref/${encodeURIComponent(id)}` }],
  };
};

export const filesCapabilities = defineCapabilities({
  sdkExportName: "files",
  protocolVersion: 2,
  events: filesEvents,
  subscribes: {
    "core.user.created": {
      version: 1,
      schema: UserCreatedDataSchema,
      async run(envelope, context) {
        await filesService.provisionUserHome(envelope.data.userId, { eventId: envelope.id, signal: context.signal });
      },
    },
  },
  presentation: filesCapabilityPresentation,
  types: {
    storage: {
      title: "Machine storage",
      description: "A managed machine storage base.",
      reader: "storage.read",
      access: { managers: (input) => listFilesManagers(input, "storage") },
    },
    template: {
      title: "File template",
      description: "A managed file template.",
      reader: "template.read",
      access: { managers: (input) => listFilesManagers(input, "template") },
    },
    folder: {
      title: "Folder",
      description: "A folder or storage root whose discussion contains its entries’ threads.",
      icon: "ti ti-folder",
      reader: "folder.read",
    },
    entry: {
      title: "File or folder",
      description: "One file or folder in an accessible Cloud or FreeIPA storage base.",
      icon: "ti ti-folders",
      color: "blue",
      reader: "entry.read",
      container: "folder",
      pages: ["/app/filesv2/ref/:id"],
    },
  },
  discussions: { item: "entry", containers: "folder.containers" },
  actions: fileActions,
  queries: {
    "storage.read": {
      title: "Read machine storage",
      description: "Read one machine storage base after the same administrator check as its share editor.",
      input: z.object({ id: z.uuid().describe("Machine storage ID from the administration list.") }).strict(),
      data: z.object({ view: CloudResourceReaderViewSchema }),
      openWorld: false,
      async run(input, context) {
        try {
          const storage = await filesService.machineStorageById(capabilityCall(context), input.id);
          return ok({
            data: { view: { title: storage.owner.name, permission: "admin" as const } },
            links: [{ rel: "open" as const, href: "/admin/filesv2?view=settings" }],
          });
        } catch (error) {
          if (!(error instanceof FilesError)) throw error;
          return fail(err.forbidden("Access denied"));
        }
      },
    },
    "template.read": {
      title: "Read file template",
      description: "Read template metadata after the same management check as its share dialog.",
      input: z.object({ id: z.uuid().describe("Template ID from the template administration list or a filesv2.template ref.") }).strict(),
      data: z.object({ view: CloudResourceReaderViewSchema }),
      openWorld: false,
      async run(input, context) {
        try {
          const template = await templateService.read(capabilityCall(context), input.id);
          return ok({
            data: { view: { title: template.name, permission: "admin" as const } },
            links: [{ rel: "open" as const, href: "/admin/filesv2?view=templates" }],
          });
        } catch (error) {
          if (!(error instanceof FilesError)) throw error;
          return fail(err.forbidden("Access denied"));
        }
      },
    },
    ...discussionQueries,
    "folder.read": {
      title: "Read discussion folder",
      description: "Read one folder or storage root with its current permission.",
      input: EntryReadInputSchema,
      data: z.object({ view: CloudResourceReaderViewSchema }),
      openWorld: false,
      run: async (input, context) => {
        try {
          const result = await filesService.resourceEntry(capabilityCall(context), input.id, true, context.signal);
          return ok({
            data: { view: result.view },
            refs: [{ type: FOLDER_TYPE, id: input.id, title: result.view.title }],
            links: [{ rel: "open", href: `/app/filesv2/ref/${encodeURIComponent(input.id)}` }],
          });
        } catch (error) {
          if (!(error instanceof FilesError || error instanceof FilegateError)) throw error;
          const { code, status } = apiError(error);
          const message = errorMessage(code, context.locale);
          if (status === 404 || code === "not_directory") return fail({ ...err.notFound("Folder"), message });
          if (status === 403) return fail(err.forbidden(message));
          throw { code, message, status };
        }
      },
    },
    ...fileQueries,
    ...activityQueries,
    "entry.read": {
      title: "Read file entry",
      description: "Read the current metadata of one filesv2.entry ref after checking access.",
      input: EntryReadInputSchema,
      data: EntryDataSchema,
      openWorld: false,
      run: async (input, context) => {
        try {
          const result = await filesService.resourceEntry(capabilityCall(context), input.id, false, context.signal);
          const storage = storageLabel(result.base, context.locale);
          const folder = parent(result.entry.path).split("/").at(-1) || storage;
          const t = filesCapabilityMessages(context.locale);
          const resourceContext = result.entry.directory ? t.folderInFolder({ folder }) : t.fileInFolder({ folder });
          const revision = markdownRevision(result.entry);
          // A picture comes from Files' own route, which checks the reader's access again on every request. Its place
          // (4:3 for an image, an upright A4 page for a document's first page) stands while it loads and when it fails.
          const picture = result.entry.directory ? null : entryPictureKind(result.entry.name);
          const image = picture
            ? [
                {
                  kind: "Image" as const,
                  src: `/api/filesv2/entries/${encodeURIComponent(input.id)}/image?${new URLSearchParams({ rev: revision })}`,
                  alt: picture === "page" ? t.firstPage({ name: result.entry.name }) : result.entry.name,
                  ratio: picture === "page" ? 210 / 297 : 4 / 3,
                },
              ]
            : [];
          const view: BlockView = {
            version: 1,
            blocks: [
              ...image,
              {
                kind: "Detail",
                title: t.previewDetails,
                items: [
                  { label: t.size, value: result.entry.size, format: { unit: "B" } },
                  {
                    label: t.previewModified,
                    // A capability carries no reader zone: the installation's (`app.timezone`), as in Mail's previews, with
                    // the setting's own default when it is empty or invalid.
                    value: dates.formatDateTime(result.entry.modified, {
                      locale: context.locale,
                      timeZone: dates.normalizeTimeZone((await coreSettings.get<string>("app.timezone"))?.trim(), "Europe/Berlin"),
                    }),
                  },
                  {
                    label: t.previewFolder,
                    value: `${storage}${parent(result.entry.path) ? ` / ${parent(result.entry.path)}` : ""}`,
                  },
                ],
              },
            ],
          };
          return ok({
            view,
            refs: [
              {
                type: ENTRY_TYPE,
                id: input.id,
                title: result.entry.name,
                context: resourceContext.replace(/\s+/g, " ").trim().slice(0, 200),
              },
            ],
            links: [
              { rel: "open", href: `/app/filesv2/ref/${encodeURIComponent(input.id)}` },
              // The download route checks access again when the person follows it; the view carries no lease.
              ...(result.entry.directory
                ? []
                : [{ rel: "download" as const, href: `/api/filesv2/entries/${encodeURIComponent(input.id)}/download` }]),
            ],
            data: {
              id: input.id,
              base: { id: result.base.id, name: result.base.name, area: result.base.area },
              ...result.entry,
              revision,
              href: entryHref(result.base.id, result.entry.path, result.entry.directory),
              view: CloudResourceReaderViewSchema.required({ container: true }).parse({
                ...result.view,
                context: resourceContext.replace(/\s+/g, " ").trim().slice(0, 200),
              }),
            },
          });
        } catch (error) {
          if (!(error instanceof FilesError || error instanceof FilegateError)) throw error;
          // Storage failures answer as in the Files API, never with Filegate's own status or message.
          const { code, status } = apiError(error);
          const message = errorMessage(code, context.locale);
          if (status === 404) return fail({ ...err.notFound("File entry"), message });
          if (status === 403) return fail(err.forbidden(message));
          throw { code, message, status };
        }
      },
    },
    "entry.search": {
      title: "Search files",
      description:
        "Find file and folder names in up to 10 accessible storage bases, one bounded source page each. The summary reports omitted bases or further results; browse Files for complete results.",
      input: UniversalSearchInputSchema,
      data: UniversalSearchDataSchema,
      openWorld: false,
      universalSearch: {
        tags: [{ tag: "file", title: "Files", description: "Search file and folder names.", aliases: ["files", "folder", "folders"] }],
        lookup: true,
      },
      run: async ({ query, limit, refs }: UniversalSearchInput, context) => {
        if (refs) {
          const entries = await filesService.lookupEntries(
            capabilityCall(context),
            refs.filter((ref) => ref.type === ENTRY_TYPE).map((ref) => ref.id),
            context.signal,
          );
          return ok({ data: entries.map(({ base, entry, id }) => entrySearchView(base, entry, id, context)), summary: undefined });
        }
        // Filegate takes at most eight words; the first eight still find what the rest would narrow.
        const q = query.trim().split(/\s+/).filter(Boolean).slice(0, SEARCH_WORD_LIMIT).join(" ");
        const available = (await filesService.bases(capabilityCall(context))).items;
        const readable = available.filter((base) => base.status === "existing");
        const bases = readable.slice(0, SEARCH_BASE_LIMIT);
        // Query failures are failures, never empty search results. Bases usually share one Filegate root, which runs
        // two searches at once, so two workers walk the bases instead of ten parallel requests waiting for a slot.
        const pages: (SearchResult | DirectoryResult)[] = [];
        let started = 0;
        const worker = async () => {
          while (started < bases.length) {
            const index = started++;
            const base = bases[index]!;
            pages[index] = q
              ? await filesService.search(capabilityCall(context), { baseId: base.id, q, signal: context.signal })
              : await filesService.list(capabilityCall(context), { baseId: base.id });
          }
        };
        await Promise.all(Array.from({ length: Math.min(SEARCH_CONCURRENCY, bases.length) }, worker));
        // Each base ranks its own hits best first; taking them in turns keeps every base's best hits near the top.
        const entries = q
          ? Array.from({ length: Math.max(0, ...pages.map((page) => page.items.length)) }, (_, rank) =>
              pages.flatMap((page) => (page.items[rank] ? [{ page, entry: page.items[rank] }] : [])),
            ).flat()
          : pages.flatMap((page) => [...page.items].sort((a, b) => b.modified.localeCompare(a.modified)).map((entry) => ({ page, entry })));
        const data = await Promise.all(
          entries.slice(0, limit).map(async ({ page, entry }) => {
            const id = await entryRef(page.base.id, entry);
            return entrySearchView(page.base, entry, id, context);
          }),
        );
        // Leave room for the result envelope and its explanatory summary. Count UTF-8 and JSON escaping.
        const byteLimit = CAPABILITY_MAX_RESULT_BYTES - 2048;
        let bytes = 2;
        const bounded = [];
        for (const item of data) {
          const itemBytes = new TextEncoder().encode(JSON.stringify(item)).byteLength + 1;
          if (bytes + itemBytes > byteLimit) break;
          bounded.push(item);
          bytes += itemBytes;
        }
        const omittedBases = readable.length - bases.length;
        const unavailableBases = available.filter((base) => base.status !== "existing").length;
        const limited =
          bounded.length < data.length ||
          omittedBases > 0 ||
          unavailableBases > 0 ||
          entries.length > limit ||
          pages.some((page) => page.next || ("truncated" in page && page.truncated));
        const summary = limited
          ? filesCapabilityMessages(context.locale).partialSearch({
              searched: bases.length,
              omitted: omittedBases,
              unavailable: unavailableBases,
            })
          : undefined;
        return ok({ data: bounded, ...(summary ? { summary } : {}) });
      },
    },
  },
  fileProvider: { list: "provider.list", read: "content.read", save: "provider.save" },
});

import { listFilesManagers } from "./service/manager-recipients";
