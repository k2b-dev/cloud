### Activity markers moved when the first page arrived

- **What happened:** A history could open empty or show a large avatar before the smaller markers and labels appeared.
- **Root cause:** Several lists still reserved space for their previous row layout. The Grids dialog rendered an empty list during the first request.
- **Error class:** A loading state used different geometry from the content it replaced.
- **Guard:** Browser tests hold back the response and compare the marker position with the first event in Grids and Files. Behavior tests check the timeline placeholders in Spaces, Mail, and Assistant.
