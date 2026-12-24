### A Code layout test loads the real frame assets

- **What happened:** A timeline layout test could pass while its bars had no status colours.
- **Root cause:** Its fixture stylesheet and font addresses did not match the frame's content security policy, so only the page's inline styles loaded.
- **Error class:** A layout assertion can miss missing theme assets.
- **Guard:** The Gantt browser test loads the Code kit and fonts from their allowed public paths, asserts the actual font and theme tokens, and checks distinct bar fills in light and dark. It also checks that a one-day bar in a five-year project stays visible inside its track.
