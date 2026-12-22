### Choosing November could leave the chart on October

- **What happened:** A step to November briefly showed that month, then October replaced it.
- **Root cause:** On a wide chart the earliest months share the same scroll position. A late scroll event chose the first month at that position.
- **Error class:** A many-to-one layout measurement overwrites a more precise user choice.
- **Guard:** The Balance Flow browser test steps both ways, delivers the final scroll event and checks the chosen month and label. It also checks manual scrolling, a redraw and a change of width.
