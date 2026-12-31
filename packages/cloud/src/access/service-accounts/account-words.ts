import { cloudAvatarImage } from "../../account/avatar-url";
import type { HomeAccount } from "./account-home";
import type { Account, Level } from "./api";
import { keyEndLine, keyEndMark, type TimeContext, usedWhen } from "./key-time";
import type { ServiceAccountWords } from "./messages";

export const accountImage = (account: Pick<HomeAccount, "id" | "avatarHash">) =>
  cloudAvatarImage({ kind: "service_account", userId: account.id, avatarHash: account.avatarHash });

export const levelWords = (level: Level | null, t: ServiceAccountWords): string =>
  level === null ? t.noAccess : { read: t.canRead, write: t.canWrite, admin: t.canAdmin }[level];

/** The account of a Code project, which Core looks after. */
export const isCode = ({ managedBy }: Pick<HomeAccount, "managedBy">) => managedBy?.appId === "core" && managedBy.for?.type === "core.code";

/** "Code · last used yesterday at 16:02": what the last run of a Code account says. Without a run on record it is silent. */
export const codeWords = (code: string, { managedBy }: Pick<HomeAccount, "managedBy">, context: TimeContext): string =>
  managedBy?.lastRunAt ? `${code} · ${context.t.used({ when: usedWhen(managedBy.lastRunAt, context) })}` : code;

/** "Key until 30 Jun 2027 · last used today at 09:40", or that there is no key. */
export const keyLine = ({ key }: Pick<HomeAccount, "key">, context: TimeContext): string => {
  const { t } = context;
  if (!key) return t.noKey;
  const used = key.lastUsedAt ? t.used({ when: usedWhen(key.lastUsedAt, context) }) : t.neverUsed;
  return `${keyEndLine(key, context)} · ${used}`;
};

/** "Can edit · Key until 30 Jun 2027 · last used today at 09:40". `note` comes after the level, if the application has one. */
export const accountLine = (account: Account, context: TimeContext, note?: string): string => {
  const { t } = context;
  const access = [levelWords(account.level, t), ...(note ? [note] : [])];
  if (account.managedBy) return [...access, isCode(account) ? codeWords(t.code, account, context) : t.byApp].join(" · ");
  return [...access, keyLine(account, context)].join(" · ");
};

/** The one thing at an account that somebody has to know: it is disabled, it waits, or its key ends soon. */
export const accountMark = (
  account: Pick<HomeAccount, "status" | "key">,
  context: TimeContext,
): { label: string; status: "warn" | "bad" } | null => {
  if (account.status === "disabled") return { label: context.t.disabled, status: "bad" };
  if (account.status === "waiting") return { label: context.t.waiting, status: "warn" };
  return account.key ? keyEndMark(account.key, context) : null;
};
