export const agentTypePresentation = {
  agent: { title: "Agent", description: "Ein Agent, mit dem eine Person oder ein Team arbeitet." },
};

export const agentQueryPresentation = {
  "agent.read": {
    title: "Agent lesen",
    description:
      "Liest Name, Beschreibung, Art und Bild eines Agenten über einen core.agent-Ref und ob der Aufrufer ihn nutzen oder verwalten darf. Liefert nie seine Einstellungen, Personen oder Orte.",
    input: { id: "ID des Agenten aus einem core.agent-Ref." },
  },
};
