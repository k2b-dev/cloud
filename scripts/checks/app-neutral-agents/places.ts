/**
 * Places from before the rule `app-neutral-agents`. The list only gets shorter: the rule fails when a file has more places
 * than here, and also when it has fewer.
 *
 * - `reason`: why the place names an app.
 * - `part`: the number or the title of the part of #7306 that removes it. `null` is a place that stays, and the reason
 *   says why it may.
 * - `files`: each file with the number of its places. A file may stand in several groups; their numbers are added.
 */
export type Places = { reason: string; part: string | null; files: Record<string, number> };

export const PLACES: readonly Places[] = [
  {
    reason: "Links to a chat, written with the address of the Assistant.",
    part: 'The app "Agents": sidebar, main chat, threads, and the links to them',
    files: {
      "apps/cloud/services/core/src/ai-chat-create.ts": 1,
      "apps/cloud/services/core/src/ai-chat-send.ts": 2,
      "apps/cloud/services/core/src/ai-notifications.ts": 3,
      "apps/cloud/services/core/src/capabilities.ts": 3,
      "apps/cloud/services/core/src/code/chat-binding.ts": 1,
      "apps/cloud/services/core/src/code/page-provenance.ts": 1,
      "apps/cloud/services/core/src/code/review-notifications.ts": 1,
      "apps/cloud/services/core/src/code/usage.ts": 1,
      "apps/cloud/services/core/src/code/waiting.ts": 1,
      "apps/cloud/services/core/src/notifications.ts": 2,
      "packages/cloud/src/ai/browser.ts": 1,
      "packages/cloud/src/ai/chat/map-block.tsx": 1,
      "packages/cloud/src/ai/message-origin.ts": 2,
      "packages/cloud/src/services/approvals/list.ts": 2,
    },
  },
  {
    reason: "Code of a chat is run by the Assistant, which the platform finds and calls by its id.",
    part: "The platform finds the runner of chat Code without naming an app",
    files: {
      "packages/cloud/src/ai/code-capability-routes.ts": 1,
      "packages/cloud/src/ai/code-runtime-tools.ts": 3,
      "packages/cloud/src/ai/code-source-tools.ts": 3,
    },
  },
  {
    reason: "A card that Code of a chat asked for is only found under the id of the Assistant.",
    part: "A card ends the turn, and the answer continues the job",
    files: {
      "packages/cloud/src/ai/executor.ts": 1,
    },
  },
  {
    reason: 'The list of waiting questions calls the Assistant "Cloud" and every other app by its name.',
    part: '"Waiting for you"',
    files: {
      "packages/cloud/src/ai/routes.ts": 2,
    },
  },
  {
    reason: "The instructions for learning and memory name built-in apps as the owners of a fact.",
    part: "What an agent learns belongs to the agent and the person",
    files: {
      "packages/cloud/src/ai/memory-learning.ts": 2,
      "packages/cloud/src/shared/ai-platform-prompt.ts": 1,
    },
  },
  {
    reason: "The model is told to offer tasks in Spaces, and when asked what it can do, to look into Spaces, chats and files first.",
    part: "An agent knows its places and what it reaches there",
    files: {
      "packages/cloud/src/shared/ai-platform-prompt.ts": 2,
    },
  },
  {
    reason: "Links to and conversions of artifacts and apps from the time before Code (`assistant.artifact`, `assistant.app`).",
    part: "The old parts are gone, and `@k2b/cloud` gets a new major version",
    files: {
      "packages/cloud/src/ai/capabilities.ts": 1,
      "packages/cloud/src/ai/migrate.ts": 1,
      "packages/cloud/src/ai/recent-resources.ts": 2,
    },
  },
  {
    reason: "German titles of the Skills that built-in apps bring. The Skill of another app has only the title it brings itself.",
    part: "Every app describes its actions and queries for people",
    files: {
      "apps/cloud/services/assistant/src/frontend/skill-presentation.ts": 7,
    },
  },
  {
    reason: "The sign of an automation is chosen by the app that starts it, although every app has an icon in the directory.",
    part: "The administration shows what each owner is allowed",
    files: {
      "apps/cloud/services/core/src/pages/admin/code/automations.port.tsx": 4,
    },
  },
  {
    reason: "Only the runner runs Code. Its id is part of the protection: nobody else may use a mandate for Code or call back.",
    part: null,
    files: {
      "apps/cloud/services/core/src/ai-code-chat.ts": 1,
      "apps/cloud/services/core/src/code/ai-loop.ts": 1,
      "apps/cloud/services/core/src/code/event-catchup.ts": 1,
      "apps/cloud/services/core/src/code/event-subscriptions.ts": 2,
      "apps/cloud/services/core/src/code/events.ts": 1,
      "apps/cloud/services/core/src/code/runner-routes.ts": 2,
      "packages/cloud/src/api/capabilities.ts": 2,
      "packages/cloud/src/services/mandates/index.ts": 4,
      "packages/cloud/src/services/mandates/policy.ts": 1,
    },
  },
  {
    reason: "The gateway is infrastructure and has no data of its own to convert. `storage` is no app but a reserved address.",
    part: null,
    files: {
      "packages/cloud/src/_internal/application-package.ts": 1,
      "packages/cloud/src/_internal/define-app.ts": 1,
    },
  },
  {
    reason: "One example of a thing, an id or a link. The sentence around it holds for every app.",
    part: null,
    files: {
      "apps/cloud/services/assistant/src/skills/skill-creator/SKILL.md": 2,
      "apps/cloud/services/core/src/ai-generation-capability.ts": 1,
      "apps/cloud/services/core/src/code/read-model/explanation.ts": 1,
      "packages/cloud/src/ai/capabilities.ts": 1,
      "packages/cloud/src/ai/system-prompt.ts": 2,
      "packages/cloud/src/shared/ai-platform-prompt.ts": 1,
    },
  },
  {
    reason: "`Mail` is a label in the invented data of an example chart, and no app.",
    part: null,
    files: {
      "apps/cloud/services/assistant/src/skills/assistant-code-mode/references/chart-kinds.md": 1,
    },
  },
  {
    reason:
      "Sentences, table rows and recipes for Code that send the model to one app. They go away, because each app brings its own. The rows that a test demands for every action, and the code blocks it checks, are not counted.",
    part: "Code that belongs to an agent, and its pages",
    files: {
      "apps/cloud/services/assistant/src/skills/cloud-assistant/SKILL.md": 1,
      "apps/cloud/services/assistant/src/skills/code-authoring/SKILL.md": 22,
      "apps/cloud/services/assistant/src/skills/code-authoring/references/access.md": 7,
      "apps/cloud/services/assistant/src/skills/code-authoring/references/ai.md": 2,
      "apps/cloud/services/assistant/src/skills/code-authoring/references/capabilities.md": 28,
      "apps/cloud/services/assistant/src/skills/code-authoring/references/data.md": 8,
      "apps/cloud/services/assistant/src/skills/code-authoring/references/events.md": 12,
      "apps/cloud/services/assistant/src/skills/code-authoring/references/file-ref.md": 4,
      "apps/cloud/services/assistant/src/skills/code-authoring/references/rebuild.md": 6,
      "apps/cloud/services/assistant/src/skills/code-authoring/references/review-before-send.md": 1,
      "apps/cloud/services/assistant/src/skills/code-authoring/references/testing.md": 4,
      "apps/cloud/services/assistant/src/skills/code-authoring/references/troubleshooting.md": 3,
      "apps/cloud/services/assistant/src/skills/code-authoring/templates/chart-report.md": 1,
      "apps/cloud/services/assistant/src/skills/code-authoring/templates/database.md": 1,
      "apps/cloud/services/assistant/src/skills/code-authoring/templates/form-app.md": 1,
      "apps/cloud/services/assistant/src/skills/code-authoring/templates/generated-file.md": 2,
      "apps/cloud/services/assistant/src/skills/code-authoring/templates/mail-automation.md": 1,
      "apps/cloud/services/assistant/src/skills/code-authoring/templates/mail-invoices.md": 2,
      "apps/cloud/services/assistant/src/skills/code-authoring/templates/survey.md": 2,
      "apps/cloud/services/assistant/src/skills/code-authoring/templates/table-filters.md": 1,
      "apps/cloud/services/assistant/src/skills/code-authoring/templates/task-due-tomorrow.md": 6,
      "apps/cloud/services/assistant/src/skills/code-authoring/templates/weekly-report.md": 1,
    },
  },
  {
    reason: "The same in the Skill for code in a chat. No test checks its code blocks against the SDK, so they are counted.",
    part: "Code that belongs to an agent, and its pages",
    files: {
      "apps/cloud/services/assistant/src/skills/assistant-code-mode/references/capabilities.md": 5,
      "apps/cloud/services/assistant/src/skills/assistant-code-mode/references/cloud.md": 1,
      "apps/cloud/services/assistant/src/skills/assistant-code-mode/references/files.md": 11,
      "apps/cloud/services/assistant/src/skills/assistant-code-mode/references/pdf.md": 3,
      "apps/cloud/services/assistant/src/skills/assistant-code-mode/references/views.md": 4,
    },
  },
];
