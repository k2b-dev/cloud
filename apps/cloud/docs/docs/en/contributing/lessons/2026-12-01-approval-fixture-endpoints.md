### Fixture endpoints must stay distinct from dynamically assigned listeners

- **What happened:** Two approval integration cases intermittently observed the wrong fixture response.
- **Root cause:** A fixed loopback endpoint used the same port that the operating system could assign to the test server, collapsing two intended fixture identities into one.
- **Error class:** A fixture constant overlaps a dynamically allocated resource.
- **Guard:** The stand-in uses a reserved example hostname with HTTPS, while the test listener uses loopback HTTP. Suite setup asserts that their normalized origins differ before any test runs.
