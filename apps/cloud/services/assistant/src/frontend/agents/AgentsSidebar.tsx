import { openGlobalSearch } from "@k2b/cloud/browser/search";
import { renderAvatarSvg } from "@k2b/cloud/shared";
import { useLocale } from "@k2b/ui";
import { Mark, type MarkProps, Menu, Nav, type NavFace, Notice, RecordHead } from "@k2b/ui/v2";
import { type Accessor, Show } from "solid-js";
import { assistantSearchOptions } from "../assistant-search";
import type { ListedAgent } from "./agents-api";
import { agentsMessages } from "./agents-messages";
import { type AgentsPlace, type AgentsWays, agentPageMenu, agentsNavGroups } from "./agents-nav";
import type { AgentsState } from "./agents-state";

/** The accent of the Assistant, as its `config.ts` names it. */
const ASSISTANT_COLOR = "#8e1b6f";

/** The robot of an agent. The default agent without a picture of its own has the sign of the Assistant. */
export const agentMark = ({ picture }: Pick<ListedAgent, "picture">): Omit<MarkProps, "label"> =>
  picture
    ? { icon: "robot", image: `data:image/svg+xml,${encodeURIComponent(renderAvatarSvg(picture))}` }
    : { icon: "moustache", color: ASSISTANT_COLOR };
const face = (agent: ListedAgent): NavFace => ({ render: () => <Mark {...agentMark(agent)} /> });

const useAgentsText = () => {
  const locale = useLocale();
  return { locale, t: () => agentsMessages.resolve([locale()]).t };
};

export type AgentsSidebarProps = { agents: AgentsState; open: Accessor<AgentsPlace | null>; ways: AgentsWays };

/**
 * The agents of a person as the sidebar of a page: their own ones, what waits for them, the Skills and the shared agents. On
 * the phone it is a page of its own, and `AgentHead` leads back to it.
 */
export const AgentsSidebar = (props: AgentsSidebarProps) => {
  const { locale, t } = useAgentsText();
  const groups = () =>
    agentsNavGroups({ list: props.agents.list(), loading: props.agents.loading(), open: props.open(), t: t(), face, ...props.ways });
  return (
    <Nav
      title={t().agents}
      icon="robot"
      actions={[{ label: t().search, icon: "search", onClick: () => openGlobalSearch(assistantSearchOptions(locale())) }]}
      groups={groups()}
      phone="groups"
      list={
        <Show when={props.agents.failed()}>
          <Notice tone="bad" title={t().failedTitle} actions={[{ label: t().retry, onClick: () => void props.agents.refresh() }]}>
            {props.agents.list() ? t().failedKept : t().failed}
          </Notice>
        </Show>
      }
    />
  );
};

/** The head of an open agent on the phone: its picture and name, and the way to its pages. The way back is the pane's own. */
export const AgentHead = (props: { agent: ListedAgent; open: Accessor<AgentsPlace | null>; ways: AgentsWays }) => {
  const { t } = useAgentsText();
  const pages = () => agentPageMenu(props.agent, props.open(), t(), props.ways);
  const shown = () => (props.open()?.kind === "threads" ? t().threads : t().chat);
  return (
    <RecordHead
      name={props.agent.name}
      mark={agentMark(props.agent)}
      switcher={
        <Show when={props.agent.threads}>
          <Menu variant="text" label={t().pages({ name: props.agent.name })} items={pages()}>
            {shown()}
          </Menu>
        </Show>
      }
    />
  );
};
