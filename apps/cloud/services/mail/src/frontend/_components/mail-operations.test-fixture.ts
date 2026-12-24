import type { Mailbox, MailboxOperationalHealth, MailboxOperatorOperations } from "../../contracts";

const now = "2026-09-24T10:00:00.000Z";

export const mailbox: Mailbox = {
  id: "Mbx123",
  name: "Support",
  description: null,
  health: "active",
  healthReason: null,
  syncEnabled: true,
  searchBackend: "auto",
  automaticReplyManagementPermission: "admin",
  accessScope: "mailbox",
  draftEditMode: "lock",
  composeSafety: { internalDomains: [], largeRecipientThreshold: 20 },
  createdAt: now,
  updatedAt: now,
};

export const health: MailboxOperationalHealth = {
  mailboxId: "Mbx123",
  health: "active",
  healthReason: null,
  syncEnabled: true,
  bindings: { total: 0, active: 0, degraded: 0, pending: 0, revoked: 0, lastVerifiedAt: null, rightsSources: {} },
  discovery: { generation: 1, lastAt: now, activeFolders: 2, missingFolders: 0, ambiguousFolders: 0, subscribedFolders: 2 },
  sync: { lastAt: now, lagSeconds: 0, runningRuns: 0, failedRuns: 0, folderStates: { current: 2 } },
  hydration: { complete: 0, pending: 0, failed: 0 },
  commands: { states: {}, maintenanceQueued: 0 },
  outbox: { states: {} },
  search: { configuredBackend: "auto", pgTextsearchInstalled: false, bm25Ready: false },
};

const folder = (id: string, name: string, path: string): MailboxOperatorOperations["folders"][number] => ({
  id,
  name,
  path,
  discoveryState: "active",
  syncStatus: "current",
  selectedForSync: true,
  actions: [],
});

export const operations: MailboxOperatorOperations = {
  mailboxId: "Mbx123",
  mailboxName: "Support",
  health: "active",
  syncEnabled: true,
  sync: { lastAt: now, lagSeconds: 0, states: {} },
  coverage: { hydration: { total: 0, covered: 0 }, search: { total: 0, covered: 0 }, threads: { total: 0, covered: 0 } },
  queues: { commands: {}, outbox: {}, workflows: {}, automaticReplies: {}, automaticReplySuppressions: {} },
  connectors: { activeBindings: 0, degradedBindings: 0, capabilities: {}, pushModes: {}, pushStates: {}, draftProjectionStates: {} },
  search: { configuredBackend: "auto", effectiveBackend: "postgres", fallbackActive: false },
  references: { configured: false, allocated: 0 },
  folders: [folder("FdA111", "Archiv", "Archiv"), folder("FdB222", "Archiv", "Projekte / 2025 / Archiv")],
  recentCommands: [],
  attentionCommands: [],
  attentionCount: 0,
  nextAttentionCursor: null,
  actions: [],
  generatedAt: now,
};
