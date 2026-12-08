import { freeipa } from "@k2b/cloud/server/services";
import { getFreeIpaConfig } from "@k2b/cloud/services";
import { z } from "zod";
import type { DirectoryGroup } from "../accounts/snapshot";
import { DIRECTORY_RESPONSE_LIMIT_BYTES } from "../accounts/snapshot";
import type { GroupChange } from "./model";

export type GroupDirectoryAnswer =
  | { ok: true; group: DirectoryGroup }
  | { ok: false; code: "directory_refused" | "directory_unavailable" | "entry_changed"; message: string; uncertain?: boolean };
export type GroupCall = (
  method: string,
  args: string[],
  options: Record<string, unknown>,
  signal?: AbortSignal,
) => ReturnType<typeof freeipa.client.call>;
export type GroupDirectory = (change: GroupChange, target: DirectoryGroup | null, memberHandle?: string) => Promise<GroupDirectoryAnswer>;
const rawSchema = z.record(z.string(), z.unknown());
const entryOf = (value: unknown) => {
  const parsed = z.object({ result: rawSchema }).safeParse(value);
  return parsed.success ? parsed.data.result : null;
};
const classes = (value: unknown) => z.array(z.string()).safeParse(value).data ?? [];
const unavailable = (message: string, uncertain = false): GroupDirectoryAnswer => ({
  ok: false,
  code: "directory_unavailable",
  message,
  uncertain,
});

/** All calls use the application's service session. The person's FreeIPA manager privileges are irrelevant. */
export const directoryWith =
  (open: () => Promise<GroupCall | null>): GroupDirectory =>
  async (change, target, memberHandle) => {
    let writing = false;
    try {
      const call = await open();
      if (!call) return unavailable("The FreeIPA service connection is unavailable.");
      const handle = change.operation === "create" ? change.handle : target?.handle;
      if (!handle)
        return { ok: false, code: "entry_changed", message: "The group no longer has the stored directory identity. Run synchronization." };
      const signal = AbortSignal.timeout(90_000); // at most three directory calls, each with FreeIPA's 30-second budget
      if (target) {
        const read = await call("group_show", [handle], { all: true }, signal);
        if (read.error?.name === "NotFound")
          return { ok: false, code: "entry_changed", message: "The directory group disappeared. Run synchronization." };
        if (read.error) return unavailable(read.error.message);
        const entry = entryOf(read.result);
        if (!entry || freeipa.util.str(entry.ipauniqueid) !== target.externalId)
          return { ok: false, code: "entry_changed", message: "The directory group changed identity. Run synchronization." };
        if (freeipa.util.str(entry.mepmanagedby) || classes(entry.objectclass).some((c) => c.toLowerCase() === "mepmanagedentry"))
          return { ok: false, code: "directory_refused", message: "FreeIPA manages this private group with its user account." };
      }
      if ("member" in change) {
        const read = await call(change.member.kind === "user" ? "user_show" : "group_show", [memberHandle ?? ""], { all: true }, signal);
        if (read.error) return unavailable(read.error.message);
        if (freeipa.util.str(entryOf(read.result)?.ipauniqueid) !== change.member.externalId)
          return { ok: false, code: "entry_changed", message: "The member changed directory identity. Run synchronization." };
      }
      const method =
        change.operation === "create"
          ? "group_add"
          : change.operation === "delete"
            ? "group_del"
            : change.operation === "member_add"
              ? "group_add_member"
              : change.operation === "member_remove"
                ? "group_remove_member"
                : change.operation === "manager_add"
                  ? "group_add_member_manager"
                  : change.operation === "manager_remove"
                    ? "group_remove_member_manager"
                    : "group_mod";
      const options: Record<string, unknown> = change.operation === "delete" ? {} : { all: true };
      if (change.operation === "create") Object.assign(options, { description: change.description, nonposix: !change.posix });
      if (change.operation === "update") options.description = change.description;
      if (change.operation === "make_posix") options.posix = true;
      if ("member" in change) options[change.member.kind] = [memberHandle];
      writing = true;
      const response = await call(method, [handle], options, signal);
      if (response.error) {
        // Transport failures may arrive after FreeIPA committed. Keep the reservation until a full read reconciles it.
        const uncertain = response.error.kind !== "rpc";
        if (uncertain) return unavailable(response.error.message, true);
        if (response.error.name === "EmptyModlist" && target && change.operation === "update")
          return { ok: true, group: { ...target, description: change.description || null } };
        return { ok: false, code: "directory_refused", message: response.error.message };
      }
      if ("member" in change) {
        const parsed = z
          .object({ failed: z.record(z.string(), z.record(z.string(), z.array(z.tuple([z.string(), z.string()])))) })
          .safeParse(response.result);
        if (!parsed.success) return unavailable("FreeIPA returned an incomplete membership result. Run synchronization.", true);
        const expected = change.operation.endsWith("add") ? "This entry is already a member" : "This entry is not a member";
        const failures = Object.values(parsed.data.failed).flatMap((values) => Object.values(values).flat());
        const failed = failures.find(([, message]) => message !== expected);
        if (failed) return { ok: false, code: "directory_refused", message: failed[1] };
      }
      if (target && change.operation === "delete") {
        const deleted = z.object({ result: z.object({ failed: z.array(z.unknown()) }) }).safeParse(response.result);
        if (!deleted.success) return unavailable("FreeIPA returned an incomplete group deletion result. Run synchronization.", true);
        if (deleted.data.result.failed.length)
          return {
            ok: false,
            code: "directory_refused",
            message: "FreeIPA refused to delete the group. Run synchronization and inspect the directory group.",
          };
        return { ok: true, group: target };
      }
      if (target && "member" in change) return { ok: true, group: target };
      const entry = entryOf(response.result);
      const externalId = freeipa.util.str(entry?.ipauniqueid);
      if (!entry || !externalId || (target && externalId !== target.externalId))
        return unavailable("FreeIPA changed the group without returning its stored identity. Run synchronization.", true);
      const gid = freeipa.util.num(entry.gidnumber);
      const gidNumber = gid !== null && Number.isSafeInteger(gid) && gid > 0 ? gid : null;
      if ((change.operation === "make_posix" || (change.operation === "create" && change.posix)) && gidNumber === null)
        return unavailable("FreeIPA did not return the POSIX group ID. Run synchronization.", true);
      return {
        ok: true,
        group: {
          externalId,
          handle,
          description: freeipa.util.str(entry.description).slice(0, 2000) || null,
          gidNumber: gidNumber ?? target?.gidNumber ?? null,
          excluded: target?.excluded ?? false,
        },
      };
    } catch {
      return unavailable("The FreeIPA service connection failed. Run synchronization before retrying an uncertain change.", writing);
    }
  };

export const groupDirectory: GroupDirectory = async (change, target, memberHandle) => {
  try {
    const config = await getFreeIpaConfig();
    if (!config.enabled || !config.configured) return unavailable("The FreeIPA service connection is unavailable.");
    const result = await directoryWith(async () => {
      const ipaSession = await freeipa.session.getServiceSession({
        url: config.url,
        serviceUser: config.serviceUser,
        servicePassword: config.servicePassword,
      });
      return (method, args, options, signal) =>
        freeipa.client.call({
          url: config.url,
          ipaSession,
          method,
          args,
          options,
          signal,
          maxResponseBytes: DIRECTORY_RESPONSE_LIMIT_BYTES,
        });
    })(change, target, memberHandle);
    if (result.ok) result.group.excluded = config.groupsExcluded.includes(result.group.handle);
    return result;
  } catch {
    return unavailable("The FreeIPA service connection is unavailable.");
  }
};
