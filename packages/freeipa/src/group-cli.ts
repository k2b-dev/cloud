import { arg, type CloudCliContext, command, confirmFlag, flag, printRows, printStructured } from "@k2b/cloud/cli";
import type { DirectoryGroup } from "./backend/accounts/snapshot";

type Pending = { people: number; changes: number; failures: string[]; message: string | null };
type Mutation = { group: DirectoryGroup; pending: Pending; notice: string | null; warning: string | null };
type GroupPage = { groups: (DirectoryGroup & { members: number; canManage: boolean })[]; next: string | null };
type Candidate = { externalId: string; handle: string };
type Person = Candidate & { displayName: string | null; via?: Candidate | null };
const path = (id: string) => `/groups/${encodeURIComponent(id)}`;
const read = async <T>(ctx: CloudCliContext, route: string): Promise<T> => ctx.readJson<T>(await ctx.fetch(`/api/freeipa${route}`));
const write = async (ctx: CloudCliContext, method: string, route: string, body?: unknown) => {
  const result = await ctx.readJson<Mutation>(
    await ctx.fetch(`/api/freeipa${route}`, {
      method,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    }),
  );
  if (!printStructured(ctx, result)) {
    ctx.print(`${result.group.handle}: directory change applied.`);
    if (result.pending.message) ctx.print(result.pending.message);
    if (result.warning) ctx.error(result.warning);
    if (result.notice) ctx.print(result.notice);
  }
};
const resolveGroup = async (ctx: CloudCliContext, ref: string): Promise<DirectoryGroup> => {
  const exact = await ctx.fetch(`/api/freeipa${path(ref)}`);
  if (exact.status !== 404) return (await ctx.readJson<{ group: DirectoryGroup }>(exact)).group;
  let after: string | null = null;
  do {
    const query = new URLSearchParams({ search: ref, ...(after ? { after } : {}) });
    const page: GroupPage = await read(ctx, `/groups?${query}`);
    const group = page.groups.find((g) => g.handle === ref);
    if (group) return group;
    after = page.next;
  } while (after);
  throw new Error(`Directory group "${ref}" was not found.`);
};
const resolveMember = async (ctx: CloudCliContext, kind: "user" | "group", ref: string) => {
  let after: string | null = null;
  do {
    const query = new URLSearchParams({ kind, search: ref, ...(after ? { after } : {}) });
    const page: { items: Candidate[]; next: string | null } = await read(ctx, `/groups/candidates?${query}`);
    const member = page.items.find((m) => m.externalId === ref || m.handle === ref);
    if (member) return { kind, externalId: member.externalId };
    after = page.next;
  } while (after);
  throw new Error(`Directory ${kind} "${ref}" was not found.`);
};
const rows = (groups: DirectoryGroup[]) =>
  groups.map((g) => ({ handle: g.handle, description: g.description ?? "", gid: g.gidNumber ?? "", id: g.externalId }));

export const directoryGroupCommands = [
  command("groups list", {
    summary: "List directory groups",
    flags: {
      search: flag.string(),
      scope: flag.enum(["all", "managed", "member", "direct"] as const, { default: "all" }),
      after: flag.string(),
    },
    async run({ ctx, flags }) {
      const query = new URLSearchParams({
        scope: flags.scope ?? "all",
        ...(flags.search ? { search: flags.search } : {}),
        ...(flags.after ? { after: flags.after } : {}),
      });
      const page = await read<GroupPage>(ctx, `/groups?${query}`);
      printRows(
        ctx,
        page,
        rows(page.groups).map((row, n) => ({ ...row, members: page.groups[n]?.members ?? "" })),
        [{ key: "handle" }, { key: "description" }, { key: "members" }, { key: "gid" }, { key: "id" }],
      );
      if (page.next && ctx.options.output === "text") ctx.print(`Next page: --after ${page.next}`);
    },
  }),
  command("groups get", {
    summary: "Read a directory group and its pending changes",
    args: { group: arg.required() },
    async run({ ctx, args }) {
      const group = await resolveGroup(ctx, args.group);
      const detail = await read<{
        group: DirectoryGroup;
        pending: Pending;
        parents: (Candidate & { description: string | null })[];
        canManage: boolean;
      }>(ctx, path(group.externalId));
      if (!printStructured(ctx, detail)) {
        printRows(ctx, detail, rows([detail.group]), [{ key: "handle" }, { key: "description" }, { key: "gid" }, { key: "id" }]);
        if (detail.pending.message) ctx.print(detail.pending.message);
        for (const failure of detail.pending.failures) ctx.error(failure);
      }
    },
  }),
  command("groups create", {
    summary: "Create a directory group",
    args: { name: arg.required() },
    flags: { description: flag.string(), posix: flag.boolean() },
    run: ({ ctx, args, flags }) => write(ctx, "POST", "/groups", { handle: args.name, description: flags.description, posix: flags.posix }),
  }),
  command("groups update", {
    summary: "Update a directory group's description",
    args: { group: arg.required() },
    flags: { description: flag.string({ required: true }) },
    async run({ ctx, args, flags }) {
      const group = await resolveGroup(ctx, args.group);
      await write(ctx, "PATCH", path(group.externalId), { description: flags.description });
    },
  }),
  command("groups make-posix", {
    summary: "Make a directory group POSIX",
    args: { group: arg.required() },
    flags: { yes: confirmFlag() },
    async run({ ctx, args, flags }) {
      if (!flags.yes) throw new Error("Refusing to make the group POSIX without --yes.");
      const group = await resolveGroup(ctx, args.group);
      await write(ctx, "PUT", `${path(group.externalId)}/posix`);
    },
  }),
  command("groups delete", {
    summary: "Delete a directory group and its Cloud grants",
    args: { group: arg.required() },
    flags: { yes: confirmFlag() },
    async run({ ctx, args, flags }) {
      const group = await resolveGroup(ctx, args.group);
      const grants = await read<{ grants: number; apps: { id: string; manages: boolean }[] } | null>(
        ctx,
        `${path(group.externalId)}/access`,
      );
      if (!flags.yes) {
        if (!printStructured(ctx, grants)) {
          ctx.print(`${grants?.grants ?? 0} Cloud grants will be removed.`);
          for (const app of grants?.apps ?? []) ctx.print(`${app.id}${app.manages ? " (admin)" : ""}`);
        }
        throw new Error("Refusing to delete the group and its grants without --yes.");
      }
      await write(ctx, "DELETE", path(group.externalId));
    },
  }),
  ...(["members", "managers"] as const).flatMap((area) => [
    command(`groups ${area} list`, {
      summary: `List directory group ${area}`,
      args: { group: arg.required() },
      flags: { direct: flag.boolean() },
      async run({ ctx, args, flags }) {
        const group = await resolveGroup(ctx, args.group);
        const result = await read<{ users: Person[]; groups: Candidate[]; effective?: Person[] }>(
          ctx,
          `${path(group.externalId)}/${area}?direct=${flags.direct ? "true" : "false"}`,
        );
        printRows(
          ctx,
          result,
          [
            ...result.users.map((m) => ({ ...m, kind: "user", name: m.displayName ?? "", via: m.via?.handle ?? "" })),
            ...result.groups.map((m) => ({ ...m, kind: "group", name: "", via: "" })),
          ],
          [
            { key: "kind" },
            { key: "handle" },
            { key: "name" },
            ...(area === "members" ? [{ key: "via" as const }] : []),
            { key: "externalId", label: "ID" },
          ],
        );
      },
    }),
    ...(["add", "remove"] as const).map((action) =>
      command(`groups ${area} ${action}`, {
        summary: `${action === "add" ? "Add" : "Remove"} a directory group ${area === "members" ? "member" : "manager"}`,
        args: { group: arg.required() },
        flags: { user: flag.string(), group: flag.string(), yes: confirmFlag() },
        async run({ ctx, args, flags }) {
          if (Boolean(flags.user) === Boolean(flags.group)) throw new Error("Pass exactly one of --user or --group.");
          if (action === "remove" && !flags.yes) throw new Error("Refusing to remove without --yes.");
          const target = await resolveGroup(ctx, args.group);
          const member = await resolveMember(ctx, flags.user ? "user" : "group", flags.user ?? flags.group ?? "");
          await write(ctx, action === "add" ? "POST" : "DELETE", `${path(target.externalId)}/${area}`, member);
        },
      }),
    ),
  ]),
];
