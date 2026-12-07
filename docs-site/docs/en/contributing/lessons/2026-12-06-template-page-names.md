### Declare names for template pages when registering routes

- **What happened:** Installed template pages appeared as “Home page” or a route path in the owner's navigation, despite having names in their HTML.
- **Root cause:** The template declared HTML titles but omitted the route titles that Cloud reads for page lists.
- **Error class:** A page's rendered title and its navigation metadata drift apart.
- **Guard:** Shipped-template checker tests assert localized route titles in the checked manifest. Runtime title tests also pin `code_sdk_invalid_route_title`, keeping runtime failures distinct from static checker diagnostics.
