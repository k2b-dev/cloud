import { z } from "zod";
import { arg, cliText, command, confirmFlag, flag, printStructured, readCliInput } from "../index";
import { apiGet, apiJson, printJsonOrTable } from "./shared";

const path = "/api/admin/core/settings";
const Configuration = z.object({ requestsEnabled: z.boolean(), actionNotice: z.string() }).strict();

export const accountAdministrationCommands = [
  command("accounts sources list", {
    summary: "List which account sources may determine administrators and any protected withdrawals",
    async run({ ctx }) {
      const state = await apiGet<{
        sources: { id: string; maySetAdmin: boolean }[];
        protectedReports: { id: string; source: string; observedAt: string }[];
        noneLeft: boolean;
        upgradePending: boolean;
      }>(ctx, `${path}/account-sources`);
      printJsonOrTable(
        ctx,
        state,
        state.sources.map((source) => ({
          ...source,
          protected: state.protectedReports.filter((report) => report.source === source.id).length,
        })),
        [
          { key: "id", label: "Source" },
          { key: "maySetAdmin", label: "May determine admins" },
          { key: "protected", label: "Protected withdrawals" },
        ],
      );
    },
  }),
  command("accounts sources operations", {
    summary: "List Core's directory operations of a source that are in progress or expired",
    args: { source: arg.required({ valueLabel: "source" }) },
    async run({ ctx, args }) {
      const state = await apiGet<{
        operations: { operationId: string; operation: string; keys: string[]; startedAt: string; expiresAt: string; expired: boolean }[];
      }>(ctx, `${path}/account-sources/${encodeURIComponent(args.source)}/operations`);
      printJsonOrTable(
        ctx,
        state,
        state.operations.map((operation) => ({ ...operation, keys: operation.keys.join(", ") })),
        [
          { key: "operationId", label: "Operation ID" },
          { key: "operation", label: "Operation" },
          { key: "keys", label: "Claims" },
          { key: "expiresAt", label: "Expires" },
          { key: "expired", label: "Expired" },
        ],
      );
    },
  }),
  command("accounts sources discard", {
    summary: "Discard an expired directory operation that nobody retries; the audit log records it",
    args: { source: arg.required({ valueLabel: "source" }), operation: arg.required({ valueLabel: "operation-id" }) },
    flags: { yes: confirmFlag("Confirm discarding the expired operation") },
    async run({ ctx, args, flags }) {
      if (!flags.yes)
        throw new Error(
          cliText(ctx, { en: "Discarding an operation requires --yes.", de: "Das Verwerfen eines Vorgangs erfordert --yes." }),
        );
      const discarded = await apiJson<{ operation: string; keys: string[] }>(
        ctx,
        "DELETE",
        `${path}/account-sources/${encodeURIComponent(args.source)}/operations/${encodeURIComponent(args.operation)}`,
      );
      if (!printStructured(ctx, discarded))
        ctx.print(cliText(ctx, { en: `Discarded ${discarded.operation}.`, de: `${discarded.operation} verworfen.` }));
    },
  }),
  command("accounts administration get", {
    summary: "Export account-request policy and the optional account/group follow-up template",
    async run({ ctx }) {
      const config = Configuration.parse(await apiGet(ctx, `${path}/account-administration`));
      if (!printStructured(ctx, config)) ctx.print(JSON.stringify(config, null, 2));
    },
  }),
  command("accounts administration set", {
    summary: "Configure account requests and the optional Liquid-Markdown follow-up template",
    flags: {
      config: flag.input({ required: true, description: "JSON with requestsEnabled and actionNotice: --config, --config-file or --stdin" }),
      yes: confirmFlag("Confirm changes to account requests and administrative follow-up notices"),
    },
    async run({ ctx, flags }) {
      if (!flags.yes)
        throw new Error(
          cliText(ctx, {
            en: "Account administration changes require --yes.",
            de: "Änderungen an der Account-Administration erfordern --yes.",
          }),
        );
      const input = await readCliInput(flags.config, { required: true, label: "Account administration configuration" });
      const config = Configuration.parse(JSON.parse(input ?? ""));
      await ctx.readJson(
        await ctx.fetch(path, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            updates: { "user.account_requests.enabled": config.requestsEnabled, "user.action_notice": config.actionNotice },
          }),
        }),
      );
      if (!printStructured(ctx, { saved: true }))
        ctx.print(cliText(ctx, { en: "Account administration saved.", de: "Account-Administration gespeichert." }));
    },
  }),
];
