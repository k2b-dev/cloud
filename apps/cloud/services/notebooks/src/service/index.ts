import type { AccessEntry } from "@k2b/cloud/contracts";
import type { CodeAccountDisplayContext } from "@k2b/cloud/server";
import { type PageParams, type Paginated, paginate } from "@k2b/stdlib";
import * as access from "./access";
import * as activity from "./activity";
import * as annotations from "./annotations";
import * as apiKeys from "./api-keys";
import * as attachments from "./attachments";
import * as backup from "./backup";
import * as calloutLooks from "./callout-looks";
import * as comments from "./comments";
import * as exporter from "./export";
import * as favorites from "./favorites";
import * as links from "./links";
import * as noteDatabase from "./note-database";
import * as notePaths from "./note-paths";
import * as propertyDefinitions from "./note-property-definitions";
import * as noteQuery from "./note-query";
import * as noteRefs from "./note-refs";
import * as notebookFigures from "./notebook-figures";
import * as notebooks from "./notebooks";
import * as notes from "./notes";
import * as pageList from "./page-list";
import * as pageTemplates from "./page-templates";
import * as presence from "./presence";
import { reindexRuntime } from "./reindex-scheduler";
import * as search from "./search";
import * as sidebarTree from "./sidebar-tree";
import * as tags from "./tags";
import * as templates from "./templates";
import * as workspaceEvents from "./workspace-events";
import { yjsSnapshotWorker } from "./yjs-snapshot-worker";

const snapshotRuntime = backup.snapshotRuntime;

const pageFromPagination = (pagination?: PageParams) => {
  if (!pagination) return null;
  const { page, perPage, offset } = paginate(pagination);
  return {
    page,
    perPage,
    offset,
  };
};

export const notebooksService = {
  activity: {
    list: activity.list,
    record: activity.record,
    noteAuthors: activity.noteAuthors,
  },
  notebook: {
    list: async (config: {
      userId: string | null;
      serviceAccountId?: string | null;
      boundNotebookId?: string | null;
      pagination?: PageParams;
      filter?: { query?: string };
    }): Promise<Paginated<notebooks.Notebook>> => {
      const pageInfo = pageFromPagination(config.pagination);
      const result = await notebooks.list({
        userId: config.userId,
        serviceAccountId: config.serviceAccountId,
        boundNotebookId: config.boundNotebookId,
        query: config.filter?.query,
        pagination: pageInfo ? { limit: pageInfo.perPage, offset: pageInfo.offset } : undefined,
      });
      const page = pageInfo?.page ?? 1;
      const perPage = pageInfo?.perPage ?? result.items.length;
      return {
        items: result.items,
        page,
        perPage,
        total: result.total,
        hasNext: page * perPage < result.total,
      };
    },
    get: notebooks.get,
    getByShortId: notebooks.getByShortId,
    create: notebooks.create,
    update: notebooks.update,
    remove: notebooks.remove,
    permission: {
      get: notebooks.getPermission,
    },
    admin: {
      list: async (config: {
        pagination?: PageParams;
        filter?: { query?: string; view?: notebooks.NotebookAdminView };
        timeZone: string;
        now?: Date;
      }): Promise<Paginated<notebooks.NotebookAdminListItem>> => {
        const { page, perPage, offset } = paginate(config.pagination);
        const result = await notebooks.listAdmin({
          search: config.filter?.query,
          view: config.filter?.view,
          pagination: { limit: perPage, offset },
          timeZone: config.timeZone,
          now: config.now,
        });
        return {
          items: result.items,
          page,
          perPage,
          total: result.total,
          hasNext: page * perPage < result.total,
        };
      },
      /** The figures over every notebook matching the filter; the activity counts calendar days in `timeZone`. */
      summary: async (config: { filter?: { query?: string }; timeZone: string; now?: Date }) =>
        notebooks.adminSummary({ search: config.filter?.query, timeZone: config.timeZone, now: config.now }),
      /** The size, the last change, the recent activity and the first who have access of the notebooks on one page. */
      activity: notebooks.adminActivity,
      /** Who changed one notebook in the last 30 days, most changes first. */
      writers: notebooks.adminWriters,
    },
    graph: links.buildNotebookGraph,
    /** The Links page's graph: whole while small, otherwise the bounded pages around one page. */
    graphView: links.buildNotebookGraphView,
    access: {
      list: async (config: {
        notebookId: string;
        display?: CodeAccountDisplayContext;
        pagination?: PageParams;
        filter?: {
          query?: string;
          principalType?: AccessEntry["principal"]["type"];
        };
      }): Promise<Paginated<AccessEntry>> => {
        const pageInfo = pageFromPagination(config.pagination);
        const result = await access.listNotebookAccessPage({
          notebookId: config.notebookId,
          display: config.display,
          query: config.filter?.query,
          principalType: config.filter?.principalType,
          pagination: pageInfo ? { limit: pageInfo.perPage, offset: pageInfo.offset } : undefined,
        });
        const page = pageInfo?.page ?? 1;
        const perPage = pageInfo?.perPage ?? result.items.length;
        return {
          items: result.items,
          page,
          perPage,
          total: result.total,
          hasNext: page * perPage < result.total,
        };
      },
      grant: access.grantNotebookAccess,
      ensureServiceAccount: access.ensureNotebookServiceAccountAccess,
      update: access.updateNotebookAccess,
      remove: access.revokeNotebookAccess,
      add: (config: { notebookId: string; accessId: string }) => access.addNotebookAccess(config.notebookId, config.accessId),
      count: (config: { notebookId: string }) => access.countNotebookAccess(config.notebookId),
      getPermission: access.getNotebookPermission,
      memberPermission: access.getNotebookMemberPermission,
      apiKeys: {
        list: apiKeys.list,
        create: apiKeys.create,
        revoke: apiKeys.revoke,
      },
    },
  },
  pageTemplate: {
    list: pageTemplates.list,
    draft: pageTemplates.draft,
    create: pageTemplates.create,
    update: pageTemplates.update,
    remove: pageTemplates.remove,
  },
  /** How the boxes of each kind look in a notebook. */
  calloutLook: {
    list: calloutLooks.list,
    change: calloutLooks.change,
    reset: calloutLooks.reset,
  },
  /** What the properties of a notebook's notes are. */
  property: {
    list: propertyDefinitions.list,
    usage: propertyDefinitions.usage,
    create: propertyDefinitions.create,
    change: propertyDefinitions.change,
    remove: propertyDefinitions.remove,
    resolveEdits: propertyDefinitions.resolveEdits,
  },
  database: {
    read: noteDatabase.read,
    createRow: noteDatabase.createRow,
    changeRow: noteDatabase.changeRow,
    takeBack: noteDatabase.takeBack,
  },
  template: {
    list: templates.list,
    get: templates.get,
    outline: templates.outline,
    welcomeOutline: templates.welcomeOutline,
    preview: templates.preview,
    welcomePreview: templates.welcomePreview,
    instantiate: templates.instantiate,
  },
  note: {
    annotations,
    list: async (config: {
      notebookId: string;
      pagination?: PageParams;
      filter?: { query?: string; parentId?: string | null };
    }): Promise<Paginated<notes.Note>> => {
      const pageInfo = pageFromPagination(config.pagination);
      const result = await notes.listPaged({
        notebookId: config.notebookId,
        query: config.filter?.query,
        parentId: config.filter?.parentId,
        pagination: pageInfo ? { limit: pageInfo.perPage, offset: pageInfo.offset } : undefined,
      });
      const page = pageInfo?.page ?? 1;
      const perPage = pageInfo?.perPage ?? result.items.length;
      return {
        items: result.items,
        page,
        perPage,
        total: result.total,
        hasNext: page * perPage < result.total,
      };
    },
    findByTitle: notes.findByTitle,
    get: notes.get,
    getByShortId: notes.getByShortId,
    getWithContent: notes.getWithContent,
    getCurrentWithContent: notes.getCurrentWithContent,
    getWithContentByShortId: notes.getWithContentByShortId,
    resolveIdsToShortIds: notes.resolveIdsToShortIds,
    resolveShortIdsToNotebookShortIds: notes.resolveShortIdsToNotebookShortIds,
    getTree: notes.getTree,
    /** The sidebar's bounded view of the tree: opened levels as windows, and the filtered lists. */
    sidebar: {
      tree: sidebarTree.loadSidebarTree,
      levels: sidebarTree.loadSidebarLevels,
      reveal: sidebarTree.revealSidebarNote,
      list: sidebarTree.loadSidebarList,
      firstNote: sidebarTree.firstSidebarNote,
      book: sidebarTree.loadBookNavigation,
    },
    /** `<notebook>:<path>` addresses and the content-free outline used by the CLI mirror. */
    paths: {
      outline: notePaths.listOutline,
      resolve: notePaths.resolvePath,
      create: notePaths.createAtPath,
    },
    create: notes.create,
    update: notes.update,
    editContent: notes.editContent,
    tableAction: notes.tableAction,
    acceptYjsUpdate: notes.acceptYjsUpdate,
    remove: notes.remove,
    move: notes.move,
    resetOrder: notes.resetOrder,
    save: notes.save,
    isLocked: notes.isLocked,
    lock: notes.lock,
    setAppearance: notes.setAppearance,
    getRoomAccessState: notes.getRoomAccessState,
    getYjsStateWithCursor: notes.getYjsStateWithCursor,
    deliverAtRestoreRevision: notes.deliverAtRestoreRevision,
    getAnchoredYjsState: notes.getAnchoredYjsState,
    adoptSnapshotAtHead: notes.adoptSnapshotAtHead,
    versions: {
      list: notes.listVersions,
      getSnapshot: notes.getVersionSnapshot,
      getWithContent: notes.getVersionWithContent,
      /** The newest version from before a time, with its text: what "changed since yesterday" compares against. */
      latestBefore: notes.getLatestVersionBefore,
      restore: notes.restoreFromSnapshot,
      restoreInPlace: notes.restoreInPlace,
      restoreAsCopy: notes.restoreAsCopy,
    },
    copyToNotebook: notes.copyToNotebook,
    search: search.searchInNotebook,
    query: noteQuery.resolveNoteQuery,
    /** ACL-safe cross-notebook search used by app search, REST, and the CLI. */
    searchAcross: search.searchAcross,
    recentForUser: notes.recentForUser,
    favorites: {
      listIds: favorites.listIds,
      isFavorite: favorites.isFavorite,
      set: favorites.setFavorite,
    },
    backlinks: {
      list: links.listBacklinks,
    },
    outgoingLinks: {
      list: links.listOutgoingLinks,
    },
    comments: {
      getByShortId: comments.getByShortId,
      listPage: comments.listPage,
      create: comments.create,
      update: comments.update,
      remove: comments.remove,
    },
  },
  presence: {
    join: presence.join,
    heartbeat: presence.heartbeat,
    leave: presence.leave,
    snapshot: presence.snapshot,
    watch: presence.watch,
  },
  workspaceEvents: {
    live: workspaceEvents.live,
    latestCursor: workspaceEvents.latestCursor,
    notebookUpdated: workspaceEvents.notebookUpdated,
    noteCreated: workspaceEvents.noteCreated,
    noteUpdated: workspaceEvents.noteUpdated,
    noteDeleted: workspaceEvents.noteDeleted,
    noteFavoriteChanged: workspaceEvents.noteFavoriteChanged,
    noteCommentsChanged: workspaceEvents.noteCommentsChanged,
    invalidated: workspaceEvents.invalidated,
  },
  /** The pages as one list a person filters: all, favorites, a tag, a search (replaces the tag page). */
  pages: {
    list: pageList.listPages,
    next: pageList.nextPages,
  },
  /** The key figures in the head of the attachments page. */
  figures: {
    attachments: notebookFigures.attachmentFigures,
  },
  tag: {
    listForNotebook: tags.listForNotebook,
    listNotesForTag: tags.listNotesForTag,
    count: tags.count,
    extractTags: tags.extractTags,
    transformHtml: tags.transformTags,
  },
  noteRefs: {
    reindexNoteRefs: noteRefs.reindexNoteRefs,
    reindexNoteRefsSafe: noteRefs.reindexNoteRefsSafe,
    reindexNotebook: noteRefs.reindexNotebook,
    reindexAll: noteRefs.reindexAll,
  },
  attachment: {
    upload: attachments.upload,
    get: attachments.get,
    getByShortId: attachments.getByShortId,
    getContent: attachments.getContent,
    getContentByShortId: attachments.getContentByShortId,
    list: attachments.list,
    listByIds: attachments.listByIds,
    listByShortIds: attachments.listByShortIds,
    /** Paginated + searchable variant — used by the overview page. */
    listPaginated: async (config: {
      notebookId: string;
      pagination?: PageParams;
      filter?: { query?: string; type?: attachments.AttachmentFilter };
    }): Promise<Paginated<attachments.ListedAttachment>> => {
      const { page, perPage, offset } = paginate(config.pagination);
      const result = await attachments.searchPaginated({
        type: config.filter?.type,
        notebookId: config.notebookId,
        search: config.filter?.query,
        pagination: { limit: perPage, offset },
      });
      return {
        items: result.items,
        page,
        perPage,
        total: result.total,
        hasNext: page * perPage < result.total,
      };
    },
    remove: attachments.remove,
    count: attachments.count,
    usageCount: attachments.usageCount,
    extractIds: attachments.extractIds,
  },
  exporter: {
    exportNotebookZip: exporter.exportNotebookZip,
  },
  backup: {
    getConfig: backup.getConfig,
    updateConfig: backup.updateConfig,
    getCron: backup.getCron,
    updateCron: backup.updateCron,
    listLogs: backup.listLogs,
    runS3: backup.runNotebookS3Backup,
  },
};

export type { NotebookActivityActor, NotebookActivityEvent, NotebookActivityPage } from "./activity";
export type { Attachment, AttachmentContent, AttachmentKind } from "./attachments";
export type { NoteComment } from "./comments";
export type { Backlink, GraphEdge, GraphNode, NoteGraph, NoteLink } from "./links";
// Re-export commonly used types
export type { CreateNotebook, Notebook, NotebookAdminListItem, UpdateNotebook } from "./notebooks";
export type {
  CreateNote,
  Note,
  NotePlacement,
  NoteTreeNode,
  NoteVersion,
  NoteWithContent,
  UpdateNote,
} from "./notes";
export {
  access,
  activity,
  attachments,
  backup,
  comments,
  exporter,
  favorites,
  links,
  notebooks,
  noteRefs,
  notes,
  presence,
  reindexRuntime,
  snapshotRuntime,
  tags,
  workspaceEvents,
  yjsSnapshotWorker,
};
