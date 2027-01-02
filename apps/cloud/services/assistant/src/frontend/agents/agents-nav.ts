import type { MenuEntry, NavFace, NavGroup, NavItem, OnNavigate } from "@k2b/ui/v2";
import type { AgentList, ListedAgent } from "./agents-api";
import type { AgentsText } from "./agents-messages";

/** What the page shows: the chat of an agent, its threads, or one of the two lists of the person. */
export type AgentsPlace = { kind: "agent" | "threads"; agentId: string } | { kind: "waiting" | "skills" };

/** Where a row leads. The page decides it, and the sidebar knows no address. */
export type AgentsWays = {
  href: (place: AgentsPlace) => string;
  /** Opens the place without loading the page. Without it, a row is a plain link. */
  onNavigate?: (place: AgentsPlace) => OnNavigate;
};

type Input = AgentsWays & {
  /** `undefined` while nothing was read yet. */
  list: AgentList | undefined;
  /** The list is read for the first time. */
  loading: boolean;
  open: AgentsPlace | null;
  t: AgentsText;
  face: (agent: ListedAgent) => NavFace | undefined;
};

/** The agent of an open place, also when the list does not hold it. */
export const openAgentId = (place: AgentsPlace | null): string | null => (place && "agentId" in place ? place.agentId : null);

const wayTo = ({ href, onNavigate }: AgentsWays, place: AgentsPlace) => ({ href: href(place), onNavigate: onNavigate?.(place) });
const count = (waiting: number) => (waiting > 0 ? waiting : undefined);

/** The name first, then everything that a row shows only as a sign: the kind, what waits, and whether it works. */
export const spokenAgent = (agent: ListedAgent, t: AgentsText): string =>
  [
    agent.name,
    agent.owned ? t.own : agent.privateChats ? t.privateKind : t.sharedKind,
    ...(agent.waiting > 0 ? [t.waits({ count: agent.waiting })] : []),
    ...(agent.working ? [t.works] : []),
  ].join(", ");

/** The sidebar as data: the own agents with "Waits for you" and "Skills" below them, then the shared agents. */
export const agentsNavGroups = ({ list, loading, open, t, face, ...ways }: Input): NavGroup[] => {
  const agents = list?.agents ?? [];
  const rowsOf = (agent: ListedAgent): NavItem[] => {
    const shown = open && "agentId" in open && open.agentId === agent.id ? open.kind : null;
    const row: NavItem = {
      label: agent.name,
      spokenLabel: spokenAgent(agent, t),
      // The default agent without a picture of its own has the sign of the Assistant.
      icon: "moustache",
      face: face(agent),
      count: count(agent.waiting),
      dot: agent.working ? "running" : undefined,
      sign: agent.privateChats ? { icon: "lock", label: t.privateChats } : undefined,
      current: shown === "agent",
      ...wayTo(ways, { kind: "agent", agentId: agent.id }),
    };
    if (!shown || !agent.threads) return [row];
    return [
      row,
      {
        label: t.threads,
        icon: "list-check",
        nested: true,
        current: shown === "threads",
        ...wayTo(ways, { kind: "threads", agentId: agent.id }),
      },
    ];
  };
  const waiting = list?.waiting ?? 0;
  return [
    {
      items: [
        ...agents.filter(({ owned }) => owned).flatMap(rowsOf),
        {
          label: t.waiting,
          icon: "hand-stop",
          count: count(waiting),
          current: open?.kind === "waiting",
          ...wayTo(ways, { kind: "waiting" }),
        },
        { label: t.skills, icon: "book-2", current: open?.kind === "skills", ...wayTo(ways, { kind: "skills" }) },
      ],
    },
    {
      label: t.shared,
      items: agents.filter(({ owned }) => !owned).flatMap(rowsOf),
      // Without an answer nobody knows yet whether agents are shared, so the group says nothing about it.
      empty: list ? t.noShared : undefined,
      loading: loading && !list ? t.loading : undefined,
    },
  ];
};

/** On the phone, the head of an open agent holds the ways that stand below its row on a wide screen. */
export const agentPageMenu = (agent: ListedAgent, open: AgentsPlace | null, t: AgentsText, ways: AgentsWays): MenuEntry[] => [
  { label: t.chat, icon: "message", page: open?.kind === "agent", ...wayTo(ways, { kind: "agent", agentId: agent.id }) },
  ...(agent.threads
    ? [{ label: t.threads, icon: "list-check", page: open?.kind === "threads", ...wayTo(ways, { kind: "threads", agentId: agent.id }) }]
    : []),
];
