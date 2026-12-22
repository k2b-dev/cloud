### Keep the application scope when the phone bar takes over search

- **What happened:** Searching in Contacts on a phone returned results from every application.
- **Root cause:** The phone menu omitted the sidebar action for signed-in people because the bar already had a button. That button opened global search without the scope supplied by the sidebar.
- **Error class:** A responsive layout moves an action but loses its context.
- **Guard:** The phone bar checks for a visible page field first, then uses the mounted workspace action. The workspace navigation test clicks the phone bar’s search button and checks that it runs the same action as the menu. It also checks that the action goes away when the page unmounts.
