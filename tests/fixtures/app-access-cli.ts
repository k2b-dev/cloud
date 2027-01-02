import { createAppAccessCommands, defineCliCommands } from "../../packages/cloud/src/cli";

/** The module of an app whose commands only manage who may use it. */
export default defineCliCommands({
  name: "ownaccountlist",
  summary: "Fictional app",
  commands: createAppAccessCommands("ownaccountlist"),
});
