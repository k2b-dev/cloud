import { type CloudCliModule, defineCliCommands } from "@k2b/cloud/cli";
import { assistantAcpCommand } from "./cli/acp";
import { assistantApprovalCommands } from "./cli/approvals";
import { assistantChatCommands, assistantManagementCommands } from "./cli/chat";
import { assistantRootCommand } from "./cli/interactive";
import { assistantPersonalizationCommands } from "./cli/personalization";
import { assistantSkillCommands } from "./cli/skills";
import { assistantTaskCommands } from "./cli/tasks";

export default defineCliCommands({
  name: "assistant",
  alias: "ai",
  shortcuts: { acp: "acp" },
  summary: "Chat with the Cloud Assistant and manage chats, files, and personalization.",
  groupSummaries: {
    approvals: "List and revoke remembered Cloud approvals",
    actions: "Review and resolve pending turn actions",
    chats: "Create, inspect, and manage Assistant chats",
    files: "Manage files in Assistant chats",
    messages: "Inspect, retry, and fork Assistant messages",
    resources: "Find structured Cloud resources used in Assistant chats",
    personalization: "Manage personal facts, preferences, and learning",
    prefs: "View and update Assistant preferences",
    skills: "List Cloud Skills and move them to and from Agent Skills folders",
    "skills access": "Manage Skill access grants",
    turns: "Watch, steer, and stop Assistant turns",
    tasks: "Export archived routine definitions",
  },
  commands: [
    assistantRootCommand,
    assistantAcpCommand,
    ...assistantApprovalCommands,
    ...assistantChatCommands,
    ...assistantManagementCommands,
    ...assistantPersonalizationCommands,
    ...assistantSkillCommands,
    ...assistantTaskCommands,
  ],
}) satisfies CloudCliModule;
