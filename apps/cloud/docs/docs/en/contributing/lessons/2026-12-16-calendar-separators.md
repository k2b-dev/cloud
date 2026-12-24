### Calendar views drew a line after their final item

- **What happened:** A horizontal line followed both the final week of the month and the final day in the agenda.
- **Root cause:** Each row drew a bottom border even when no row followed it.
- **Error class:** A separator became a closing edge.
- **Guard:** The Calendar browser test checks one divider between adjacent rows and none at the bottom in both views and themes. Each week has a preceding row, starting with the weekday header. Agenda days only have a divider when another day precedes them.
