### Parts in a ported column started 20 px inside it

- **What happened:** in the Spaces settings a Row started on the edge of its column, while Facts, an empty state, an inset notice and the API keys section started 20 px (16 px on the phone) inside it. One column had two edges. Three screens pulled their notice back with a negative margin.
- **Root cause:** the rule for ported markup named only Row. Every other part kept the inset it needs on the edge of a pane.
- **Error class:** a rule about a place (a ported column) written for one part instead of for all parts that can stand there.
- **Guard:** the rule covers Facts, Empty, Failed, an inset Notice and a Section. `port-row-edge.browser.test.ts` checks one edge at 390, 1024 and 1440 px, and that a dialog opened from the column keeps its own edge.
