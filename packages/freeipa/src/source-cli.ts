import { arg, type CloudCliContext, command, confirmFlag, flag, printStructured, readCliInput } from "@k2b/cloud/cli";
import type { SourcePreview } from "@k2b/cloud/contracts";
import type { SourceSwitch } from "./backend/accounts/switch";

const apiPath = (path: string) => `/api/freeipa/source${path}`;

const readJson = async <T>(ctx: CloudCliContext, path: string, init?: RequestInit): Promise<T> =>
  ctx.readJson<T>(await ctx.fetch(apiPath(path), init));

/** The first characters of a fingerprint, as Core's confirmation page shows them. */
export const fingerprintPrefix = (fingerprint: string) => fingerprint.slice(0, 12);

/** What the preview means for the operator, in lines: what changes, and whether one attempt can carry it. */
export const previewLines = (preview: SourcePreview, confirm: string): string[] => {
  const { takeover } = preview;
  const seconds = (ms: number) => Math.ceil(ms / 1000);
  const lines = [
    `Accounts: ${takeover.accounts}. Groups: ${takeover.groups}. One attempt needs ${seconds(takeover.budgetMs)} s of at most ${seconds(takeover.maxBudgetMs)} s.`,
    `Removed accounts: ${preview.accounts.removed.length}. New accounts: ${preview.accounts.created.length}.`,
    `Deleted groups: ${preview.groups.deleted.length}. Code policy changes: ${preview.codePolicy.length}.`,
    `Open account requests in Core: ${preview.pendingRequests}.`,
    `Access changes: ${preview.access.filter((change) => change.account !== null).length}. Administrator changes: ${
      preview.admins.granted.length + preview.admins.revoked.length
    }.`,
  ];
  if (takeover.budgetMs > takeover.maxBudgetMs)
    return [
      ...lines,
      "The takeover cannot run: one attempt would hold Core's administrator lock longer than it may, for this many accounts and groups.",
    ];
  if (preview.pendingRequests)
    lines.push("Accept or deny the open account requests in Core first: the takeover refuses while any are open.");
  return [...lines, `Fingerprint: ${fingerprintPrefix(preview.fingerprint)}`, `Confirm in Core: ${confirm}`];
};

/** Why a takeover ended, in words; a refusal that names the size is never worth a retry. */
export const switchLines = (state: SourceSwitch): string[] => {
  if (state.state === "running") return [`Takeover ${state.id} is running (attempt ${state.attempt}).`];
  if (state.state === "switched") {
    const lines = [`Takeover ${state.id} is done: FreeIPA manages the accounts.`];
    if (state.syncError)
      lines.push(
        `The first sync did not start: ${state.syncError}`,
        "Start the takeover again without a ticket (cld freeipa source switch --yes); it starts the first sync.",
      );
    return lines;
  }
  const lines = [`Takeover ${state.id} failed: ${state.reason ?? "unknown"}.`];
  if (state.message) lines.push(state.message);
  if (state.reason === "too_large_for_one_attempt") lines.push("Do not retry: the directory is too large for one takeover attempt.");
  else if (state.reason === "pending_requests")
    lines.push("Accept or deny the open account requests in Core, then start again with the same ticket while it lasts.");
  else if (state.reason === "window_not_quiet")
    lines.push(`The last reason was ${state.lastReason ?? "unknown"}; start again within the ticket's 15 minutes.`);
  return lines;
};

export const sourceCommands = [
  command("source preview", {
    summary: "Preview the takeover of Core's FreeIPA accounts",
    async run({ ctx }) {
      const result = await readJson<{ preview: SourcePreview; confirm: string }>(ctx, "/preview");
      if (printStructured(ctx, result)) return;
      for (const line of previewLines(result.preview, new URL(result.confirm, ctx.options.server).href)) ctx.print(line);
    },
  }),
  command("source switch", {
    summary: "Start the takeover with the ticket from Core's confirmation page",
    flags: {
      ticket: flag.input({
        name: "ticket",
        fileName: "ticket-file",
        description: "The ticket, from standard input (--stdin) or a file; never as a value on the command line",
      }),
      yes: confirmFlag("Start the takeover"),
    },
    async run({ ctx, flags }) {
      if (!flags.yes) throw new Error("Refusing to start the takeover without --yes.");
      // A value on the command line stays in the shell's history and the process list.
      if (flags.ticket.source === "value") throw new Error("Pass the ticket with --stdin or --ticket-file, not as a value.");
      const ticket = (await readCliInput(flags.ticket, { label: "ticket", trimFinalNewline: true }))?.trim();
      const started = await readJson<SourceSwitch>(ctx, "/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(ticket ? { ticket } : {}),
      });
      if (printStructured(ctx, started)) return;
      ctx.print(`Takeover ${started.id} started. Follow it with: cld freeipa source switch status ${started.id}`);
    },
  }),
  command("source switch status", {
    summary: "Show where a takeover stands",
    args: { id: arg.required({ valueLabel: "takeover" }) },
    async run({ ctx, args }) {
      const state = await readJson<SourceSwitch>(ctx, `/switch/${encodeURIComponent(args.id)}`);
      if (printStructured(ctx, state)) return;
      for (const line of switchLines(state)) ctx.print(line);
    },
  }),
];
