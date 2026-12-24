import { type CliArgSpec, type CliFlagSpec, type CloudCliContext, cloudCliLanguage, type command, defineCliCommands } from "@k2b/cloud/cli";
import { accessCommands } from "./cli/access";
import { GRIDS_CLI_HELP_DE } from "./cli/help-de";
import { v2RecordCommands } from "./cli/v2-records";

export const gridsCommands = [...v2RecordCommands, ...accessCommands];

type CommandDefinition = ReturnType<typeof command>;

/** Help text in the request language; English text is the catalog key, and command syntax stays unchanged. */
const helpText = (locale: string | undefined) => {
  const german = cloudCliLanguage(locale) === "de";
  return <T extends string | undefined>(text: T): T => (german && text ? ((GRIDS_CLI_HELP_DE[text] ?? text) as T) : text);
};

const localizeSpecs = <T extends CliArgSpec | CliFlagSpec>(specs: Record<string, T> | undefined, t: ReturnType<typeof helpText>) =>
  specs && Object.fromEntries(Object.entries(specs).map(([key, spec]) => [key, { ...spec, description: t(spec.description) }]));

export const localizeGridsCommand = (definition: CommandDefinition, locale: string | undefined): CommandDefinition => {
  const t = helpText(locale);
  return {
    ...definition,
    summary: t(definition.summary),
    description: t(definition.description),
    args: localizeSpecs(definition.args, t),
    flags: localizeSpecs(definition.flags, t),
  };
};

export const GRIDS_CLI_SUMMARY = "Work with the records of Grids bases and who may open them through the Grids HTTP API.";

export const GRIDS_GROUP_SUMMARIES: Readonly<Record<string, string>> = {
  records: "Read, create, change, and finalise records of Grids tables",
  access: "List, grant, change, and revoke who may open a Grids base",
};

const gridsCli = (locale?: string) => {
  const t = helpText(locale);
  return defineCliCommands({
    name: "grids",
    summary: t(GRIDS_CLI_SUMMARY),
    groupSummaries: Object.fromEntries(Object.entries(GRIDS_GROUP_SUMMARIES).map(([path, summary]) => [path, t(summary)])),
    commands: gridsCommands.map((definition) => localizeGridsCommand(definition, locale)),
  });
};

const module = gridsCli();
export default {
  ...module,
  help: (locale?: string) => gridsCli(locale).help!(),
  run: (ctx: CloudCliContext) => gridsCli(ctx.options.locale).run(ctx),
};
