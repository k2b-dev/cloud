/**
 * `cld admin service-accounts` — one service account by its id: a standalone one, or one that the changeover to one
 * account for each API key disabled or left waiting for its app.
 */
import { z } from "zod";
import { ServiceAccountOwnerSchema, ServiceAccountStatusSchema } from "../../contracts/shared";
import { arg, type CloudCliContext, cliText, command, confirmFlag, printStructured } from "../index";
import { apiGet, apiJson } from "./shared";

const account = z.object({
  id: z.string(),
  name: z.string(),
  status: ServiceAccountStatusSchema,
  owner: ServiceAccountOwnerSchema.nullable(),
});
type Account = z.infer<typeof account>;

const path = (id: string) => `/api/admin/identity/service-accounts/${encodeURIComponent(z.uuid().parse(id))}`;

const statusWord = (ctx: CloudCliContext, status: Account["status"]) =>
  cliText(
    ctx,
    {
      active: { en: "active", de: "aktiv" },
      disabled: { en: "disabled", de: "deaktiviert" },
      waiting: { en: "waiting for its app", de: "wartet auf die App" },
    }[status],
  );

const ownerWord = (ctx: CloudCliContext, owner: Account["owner"]) =>
  owner?.kind === "person"
    ? `${cliText(ctx, { en: "person", de: "Person" })} ${owner.userId}`
    : owner?.kind === "resource"
      ? `${owner.ref.type} ${owner.ref.id}`
      : owner?.kind === "organization"
        ? cliText(ctx, { en: "organization", de: "Organisation" })
        : cliText(ctx, { en: "unknown", de: "unbekannt" });

const print = (ctx: CloudCliContext, shown: Account) => {
  if (printStructured(ctx, shown)) return;
  ctx.table(
    [
      { key: cliText(ctx, { en: "Name", de: "Name" }), value: shown.name },
      { key: "ID", value: shown.id },
      { key: cliText(ctx, { en: "Belongs to", de: "Gehört zu" }), value: ownerWord(ctx, shown.owner) },
      { key: cliText(ctx, { en: "Status", de: "Status" }), value: statusWord(ctx, shown.status) },
    ],
    [{ key: "key" }, { key: "value" }],
  );
};

const setStatus = async (ctx: CloudCliContext, id: string, status: "active" | "disabled") =>
  print(ctx, account.parse(await apiJson(ctx, "PATCH", path(id), { status })));

export const serviceAccountCommands = [
  command("service-accounts show", {
    summary: "Show the owner and status of one service account",
    args: { id: arg.required({ valueLabel: "account-id" }) },
    async run({ ctx, args }) {
      print(ctx, account.parse(await apiGet(ctx, path(args.id))));
    },
  }),
  command("service-accounts enable", {
    summary: "Enable a disabled service account; one that waits for its app cannot be enabled by hand",
    args: { id: arg.required({ valueLabel: "account-id" }) },
    flags: { yes: confirmFlag("Enable this service account") },
    async run({ ctx, args, flags }) {
      if (!flags.yes)
        throw new Error(
          cliText(ctx, { en: "Enabling a service account requires --yes.", de: "Ein Dienstkonto zu aktivieren erfordert --yes." }),
        );
      await setStatus(ctx, args.id, "active");
    },
  }),
  command("service-accounts disable", {
    summary: "Disable a service account; every key and token of it stops working at once",
    args: { id: arg.required({ valueLabel: "account-id" }) },
    flags: { yes: confirmFlag("Disable this service account") },
    async run({ ctx, args, flags }) {
      if (!flags.yes)
        throw new Error(
          cliText(ctx, { en: "Disabling a service account requires --yes.", de: "Ein Dienstkonto zu deaktivieren erfordert --yes." }),
        );
      await setStatus(ctx, args.id, "disabled");
    },
  }),
];
