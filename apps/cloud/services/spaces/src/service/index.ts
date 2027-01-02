import { sql } from "@k2b/cloud";
import type { AccessSubject } from "@k2b/cloud/server";
import { type PageParams, type Paginated, paginate } from "@k2b/stdlib";
import type { AccessEntry, Space, SpaceColumn, SpaceComment, SpaceItem, SpaceItemLink, SpaceTag } from "@/contracts";
import * as access from "./access";
import * as activity from "./activity";
import * as apiKeys from "./api-keys";
import * as calendarInvitations from "./calendar-invitations";
import * as columns from "./columns";
import * as comments from "./comments";
import * as ical from "./ical";
import * as itemAttachments from "./item-attachments";
import * as itemChecklist from "./item-checklist";
import * as itemDependencies from "./item-dependencies";
import { readItemHistory } from "./item-history";
import * as itemLinks from "./item-links";
import * as itemResourceReferences from "./item-resource-references";
import * as itemTemplates from "./item-templates";
import * as items from "./items";
import { resolveLinkPreviews } from "./link-previews";
import type { SpaceReader } from "./people";
import type { ReactionViewer } from "./reactions";
import * as reactions from "./reactions";
import * as spaces from "./spaces";
import * as tags from "./tags";
import * as work from "./task-work";
import * as wormholes from "./wormholes";

/** A change that answers with the item, and the language of the reader who gets it. */
type InLanguage<Change extends (params: never) => unknown> = Parameters<Change>[0] & { locale: string };

const paginateItems = <T>(items: T[], pagination?: PageParams): Paginated<T> => {
  if (!pagination) {
    return {
      items,
      page: 1,
      perPage: items.length,
      total: items.length,
      hasNext: false,
    };
  }

  const { page, perPage, offset } = paginate(pagination);
  const sliced = items.slice(offset, offset + perPage);
  return {
    items: sliced,
    page,
    perPage,
    total: items.length,
    hasNext: page * perPage < items.length,
  };
};

export const spacesService = {
  activity,
  calendarInvitations,
  space: {
    listWithPermission: spaces.listPage,
    list: async (config: {
      subject: AccessSubject;
      requiredLevel?: "read" | "write" | "admin";
      pagination?: PageParams;
      filter?: { query?: string };
    }): Promise<Paginated<Space>> => {
      const items = await spaces.list({
        subject: config.subject,
        requiredLevel: config.requiredLevel,
      });

      const query = config.filter?.query?.trim().toLowerCase();
      const filtered =
        query && query.length > 0
          ? items.filter((space) => {
              const name = space.name.toLowerCase();
              const description = (space.description ?? "").toLowerCase();
              return name.includes(query) || description.includes(query);
            })
          : items;

      return paginateItems(filtered, config.pagination);
    },
    get: spaces.get,
    getDetail: spaces.getDetail,
    deletionScope: spaces.getDeletionScope,
    create: spaces.create,
    update: spaces.update,
    remove: spaces.remove,
    regenerateICalToken: spaces.regenerateICalToken,
    getByICalToken: spaces.getByICalToken,
    githubToken: {
      set: spaces.setGitHubToken,
      has: spaces.hasGitHubToken,
      get: spaces.getGitHubToken,
    },
    admin: {
      list: async (config: {
        pagination?: PageParams;
        filter?: { query?: string; view?: spaces.SpaceAdminView };
        /** The moment the administration's window ends; now by default. */
        now?: Date;
      }): Promise<Paginated<spaces.SpaceAdminListItem>> => {
        const { page, perPage, offset } = paginate(config.pagination);
        const result = await spaces.listAdmin({
          search: config.filter?.query,
          view: config.filter?.view,
          now: config.now,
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
      summary: async (config: { filter?: { query?: string }; now?: Date }) =>
        spaces.adminSummary({ search: config.filter?.query, now: config.now }),
      /** The open items, the changes, the last change and the first who have access of one page's Spaces, in one statement. */
      activity: spaces.adminActivity,
      /** Who changed one Space in the administration's window, most changes first. */
      writers: spaces.adminWriters,
    },
  },
  column: {
    list: async (config: { spaceId: string; pagination?: PageParams; filter?: { query?: string } }): Promise<Paginated<SpaceColumn>> => {
      const items = await columns.list({ spaceId: config.spaceId });
      const query = config.filter?.query?.trim().toLowerCase();
      const filtered = query && query.length > 0 ? items.filter((column) => column.name.toLowerCase().includes(query)) : items;
      return paginateItems(filtered, config.pagination);
    },
    get: columns.get,
    firstOpen: columns.firstOpen,
    create: columns.create,
    update: columns.update,
    remove: columns.remove,
    reorder: columns.reorder,
    virtual: {
      list: columns.listVirtual,
      enable: columns.enableVirtual,
      disable: columns.disableVirtual,
    },
  },
  tag: {
    list: async (config: { spaceId: string; pagination?: PageParams; filter?: { query?: string } }): Promise<Paginated<SpaceTag>> => {
      const items = await tags.list({ spaceId: config.spaceId });
      const query = config.filter?.query?.trim().toLowerCase();
      const filtered = query && query.length > 0 ? items.filter((tag) => tag.name.toLowerCase().includes(query)) : items;
      return paginateItems(filtered, config.pagination);
    },
    get: tags.get,
    create: tags.create,
    update: tags.update,
    remove: tags.remove,
  },
  template: {
    list: itemTemplates.list,
    get: itemTemplates.get,
    findByName: itemTemplates.findByName,
    create: itemTemplates.create,
    update: itemTemplates.update,
    remove: itemTemplates.remove,
    draft: itemTemplates.draft,
  },
  wormhole: {
    listUsable: wormholes.listUsable,
    listConfigured: wormholes.listConfigured,
    listDestinations: wormholes.listDestinations,
    create: wormholes.create,
    update: wormholes.update,
    reorder: wormholes.reorder,
    remove: wormholes.remove,
    transfer: wormholes.transfer,
  },
  item: {
    work,
    reactions,
    list: async (config: {
      spaceId: string;
      includeCompleted?: boolean;
      viewer?: ReactionViewer;
      pagination?: PageParams;
      filter?: { query?: string };
    }): Promise<Paginated<SpaceItem>> => {
      const entries = await items.list({
        spaceId: config.spaceId,
        includeCompleted: config.includeCompleted,
        viewer: config.viewer,
      });
      const query = config.filter?.query?.trim().toLowerCase();
      const filtered =
        query && query.length > 0
          ? entries.filter((item) => {
              const title = item.title.toLowerCase();
              const description = (item.description ?? "").toLowerCase();
              return title.includes(query) || description.includes(query);
            })
          : entries;
      return paginateItems(filtered, config.pagination);
    },
    listFiltered: items.listFiltered,
    /** Several ungrouped lists of one Space in a fixed number of statements, such as the board's columns. */
    listFilteredBatch: items.listFilteredBatch,
    listAssignableUsers: items.listAssignableUsers,
    /** Single-query cross-space search used by the global search dialog. */
    searchAcross: items.searchAcross,
    // Whoever gets an item reads who claimed it, so each of these asks for the language of its reader.
    get: (params: { id: string } & items.ItemReading) => items.get(params),
    findByTitle: items.findByTitle,
    getRecurringOverride: items.getRecurringOverride,
    seriesOfOverride: items.seriesOfOverride,
    create: items.create,
    replayCreate: items.replayCreate,
    update: (params: InLanguage<typeof items.update>) => items.update(params),
    splitRecurring: items.splitRecurring,
    removeRecurrence: items.removeRecurrence,
    isRemovalOutdated: items.isRemovalOutdated,
    remove: items.remove,
    move: (params: InLanguage<typeof items.move>) => items.move(params),
    setCompleted: (params: InLanguage<typeof items.setCompleted>) => items.setCompleted(params),
    setAssignees: items.setAssignees,
    setTags: items.setTags,
    calendar: {
      list: items.listCalendar,
      listSourcePage: items.listCalendarSourcePage,
      overdue: items.countCalendarOverdue,
      checkOverlap: items.checkOverlap,
    },
    tasks: {
      listMine: items.listMyTasks,
    },
    dashboardSnapshot: items.dashboardSnapshot,
    references: itemResourceReferences,
    links: {
      list: itemLinks.list,
      add: itemLinks.add,
      remove: itemLinks.remove,
      /** Links with display previews; `cached` (SSR) never fetches, `fill` (API) fetches misses. */
      listWithPreviews: async (params: { itemId: string; spaceId: string; mode: "cached" | "fill" }): Promise<SpaceItemLink[]> =>
        resolveLinkPreviews(await itemLinks.list({ itemId: params.itemId }), {
          spaceId: params.spaceId,
          mode: params.mode,
          token: () => spaces.getGitHubToken({ id: params.spaceId }),
        }),
    },
    dependencies: itemDependencies,
    attachments: itemAttachments,
    checklist: itemChecklist,
    history: readItemHistory,
  },
  comment: {
    list: async (config: {
      itemId: string;
      recurrenceId?: string | null;
      reader: SpaceReader | null;
      pagination?: PageParams;
      filter?: { query?: string };
    }): Promise<Paginated<SpaceComment>> => {
      return comments.list({
        itemId: config.itemId,
        recurrenceId: config.recurrenceId,
        reader: config.reader,
        pagination: config.pagination,
        query: config.filter?.query,
      });
    },
    get: comments.get,
    isOwn: comments.isOwn,
    create: comments.create,
    update: comments.update,
    remove: comments.remove,
  },
  access: {
    list: async (config: {
      spaceId: string;
      /** Server-side presentation decision after the local resource permission check. */
      canManageTarget?: boolean;
      cloudAdmin?: boolean;
      locale?: string;
      pagination?: PageParams;
      filter?: {
        query?: string;
        principalType?: AccessEntry["principal"]["type"];
      };
    }): Promise<Paginated<AccessEntry>> => {
      const items = await access.listSpaceAccess(config.spaceId, sql, {
        canManageTarget: config.canManageTarget,
        cloudAdmin: config.cloudAdmin,
        locale: config.locale,
      });
      const query = config.filter?.query?.trim().toLowerCase();
      const principalType = config.filter?.principalType;

      const filtered = items.filter((entry) => {
        if (principalType && entry.principal.type !== principalType) {
          return false;
        }
        if (!query) return true;

        const displayName = (entry.displayName ?? "").toLowerCase();
        if (displayName.includes(query)) return true;

        if (entry.principal.type === "user") {
          return entry.principal.userId.toLowerCase().includes(query);
        }
        if (entry.principal.type === "group") {
          return entry.principal.groupId.toLowerCase().includes(query);
        }
        if (entry.principal.type === "service_account") {
          return entry.principal.serviceAccountId.toLowerCase().includes(query);
        }
        if (entry.principal.type === "authenticated") {
          return "all signed-in users authenticated".includes(query);
        }
        return "public".includes(query);
      });

      return paginateItems(filtered, config.pagination);
    },
    grant: access.grantSpaceAccess,
    remove: access.revokeSpaceAccess,
    update: access.updateSpaceAccessPermission,
    add: (config: { spaceId: string; accessId: string }) => access.addSpaceAccess(config.spaceId, config.accessId),
    count: (config: { spaceId: string }) => access.countSpaceAccess(config.spaceId),
    ensureServiceAccount: access.ensureSpaceServiceAccountAccess,
    apiKeys: {
      list: apiKeys.list,
      create: apiKeys.create,
      revoke: apiKeys.revoke,
    },
  },
  ical: {
    getByToken: ical.getByToken,
    generate: ical.generate,
  },
};

// Re-export types needed by widgets
export type { ItemAcrossKind, ItemAcrossResult, TaskItem } from "./items";
export type { SpaceAdminListItem, SpaceWithPermission } from "./spaces";
export { access, activity, calendarInvitations, columns, comments, ical, items, itemTemplates, spaces, tags, wormholes };
