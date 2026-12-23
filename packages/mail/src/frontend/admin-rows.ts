import { type DateContext, dates } from "@k2b/stdlib";
import type { Status } from "@k2b/ui/v2";
import type { PlatformMailboxOperationSummary } from "../contracts";
import type { MailSecurityPolicy, MailSecurityReport } from "../security-contracts";
import type { KeptConversationSummary } from "../service/kept-conversations";
import type { MailAdminKeptRow } from "./_components/v2/MailAdminKeptList.island";
import type { MailAdminMailboxRow } from "./_components/v2/MailAdminMailboxes.island";
import type { SecurityReportRow, SecurityRuleRow } from "./_components/v2/MailAdminSecurity.island";
import { mailKeptAdminMessages } from "./kept-admin-messages";
import { mailPageMessages } from "./pages-messages";

export const ADMIN_PAGE_SIZE = 50;

export const formatBytes = (value: number, locale: string): string => {
  const format = (number: number, maximumFractionDigits: number) => new Intl.NumberFormat(locale, { maximumFractionDigits }).format(number);
  if (value < 1024) return `${format(value, 0)} B`;
  if (value < 1024 * 1024) return `${format(value / 1024, 1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${format(value / (1024 * 1024), 1)} MB`;
  return `${format(value / (1024 * 1024 * 1024), 2)} GB`;
};

/** Initial HTML and every batch read through the API use the same units, clock and state labels. */
export const mailboxRows = (items: PlatformMailboxOperationSummary[], locale: string, dateConfig: DateContext): MailAdminMailboxRow[] => {
  const { t } = mailPageMessages.resolve([locale]);
  const healthLabel = (health: PlatformMailboxOperationSummary["health"]): string => {
    if (health === "active") return t.healthActive;
    if (health === "paused") return t.healthPaused;
    if (health === "degraded") return t.healthDegraded;
    if (health === "reconnecting") return t.healthReconnecting;
    if (health === "verifying") return t.healthVerifying;
    if (health === "bootstrapping") return t.healthBootstrapping;
    return t.healthUnknown;
  };
  const healthStatus = (health: PlatformMailboxOperationSummary["health"]): Status | undefined => {
    // a mailbox that runs needs nothing: its state stays neutral, colour is for trouble (identity B, rule 7)
    if (health === "active") return undefined;
    if (health === "paused") return undefined;
    if (health === "degraded" || health === "reconnecting" || health === "verifying" || health === "bootstrapping") return "warn";
    return "bad";
  };
  return items.map((row) => ({
    id: row.mailboxId,
    name: row.mailboxName,
    health: { label: healthLabel(row.health), status: healthStatus(row.health) },
    sync: row.sync.lastAt
      ? {
          text: dates.formatDateTimeRelative(row.sync.lastAt, dateConfig),
          title: dates.formatDateTime(row.sync.lastAt, dateConfig),
          iso: row.sync.lastAt,
        }
      : null,
    administrators: row.access.administrators,
    people: row.access.total,
    storage: row.storage ? formatBytes(row.storage.logicalTotalBytes, locale) : null,
    attention: row.attentionCount,
  }));
};

/** Both IDs must already be public. */
export const keptRow = (item: KeptConversationSummary, locale: string, dateConfig: DateContext): MailAdminKeptRow => {
  const { t } = mailKeptAdminMessages.resolve([locale]);
  const { mailboxId, conversationId } = item;
  return {
    mailboxId,
    conversationId,
    href: `/admin/mail/kept/${mailboxId}/${conversationId}`,
    mailboxName: item.mailboxName,
    mailboxDeleted: item.mailboxDeleted,
    subject: item.subject?.trim() || t.noSubject,
    sender: item.sender?.name?.trim() || item.sender?.address || t.unknownSender,
    date: item.lastMessageAt
      ? {
          text: dates.formatDate(item.lastMessageAt, dateConfig),
          title: dates.formatDateTime(item.lastMessageAt, dateConfig),
          iso: item.lastMessageAt,
        }
      : null,
    keptBy: item.keptBy.displayName,
    keptSince: {
      text: dates.formatDate(item.keptAt, dateConfig),
      title: dates.formatDateTime(item.keptAt, dateConfig),
      iso: item.keptAt,
    },
  };
};

export const reportRows = (reports: MailSecurityReport[], locale: string, dateConfig: DateContext): SecurityReportRow[] => {
  const { t } = mailPageMessages.resolve([locale]);
  const reportState = (status: MailSecurityReport["status"]): SecurityReportRow["state"] => {
    if (status === "new") return { label: t.reportStatusNew, status: "warn" };
    if (status === "in_review") return { label: t.reportStatusInReview, status: "warn" };
    if (status === "confirmed") return { label: t.reportStatusConfirmed, status: "bad" };
    return { label: t.reportStatusDismissed };
  };
  const findingTitle = (finding: MailSecurityReport["assessment"]["findings"][number]) => {
    if (finding.code === "admin_deny_policy") return t.findingBlockedTitle;
    if (finding.code === "authentication_failed") return t.findingAuthenticationTitle;
    if (finding.code === "reply_to_mismatch") return t.findingReplyToTitle;
    if (finding.code === "misleading_link") return t.findingLinkTitle;
    if (finding.code === "protected_identity_mismatch") return t.findingIdentityTitle;
    return finding.title;
  };

  return reports.map((report) => ({
    report,
    state: reportState(report.status),
    findings: report.assessment.findings.map(findingTitle).join(" · ") || t.reportedByUser,
    updated: {
      text: dates.formatDateTimeRelative(report.updatedAt, dateConfig),
      title: dates.formatDateTime(report.updatedAt, dateConfig),
      iso: report.updatedAt,
    },
  }));
};

export const ruleRows = (policies: MailSecurityPolicy[], locale: string): SecurityRuleRow[] => {
  const { t } = mailPageMessages.resolve([locale]);
  const policyTarget = (target: MailSecurityPolicy["target"]): string => {
    if (target === "sender_address") return t.targetSenderAddress;
    if (target === "sender_domain") return t.targetSenderDomain;
    return t.targetLinkDomain;
  };
  return policies.map((policy) => ({
    policy,
    rule: policy.disposition === "deny" ? t.block : t.trust,
    target: policyTarget(policy.target),
  }));
};

export const securityBatch = <Row>(items: Row[], offset: number) => ({
  rows: items.slice(0, ADMIN_PAGE_SIZE),
  nextCursor: items.length > ADMIN_PAGE_SIZE ? String(offset + ADMIN_PAGE_SIZE) : null,
});
