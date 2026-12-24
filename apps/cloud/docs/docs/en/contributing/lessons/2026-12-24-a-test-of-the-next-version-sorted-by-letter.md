### A test of the next version sorted by letter

- **What happened:** The release pull request for Cloud 0.99.0 failed in `release.test.ts`. The test had passed with every version before.
- **Root cause:** The test releases the versions after the current one and sorts their tags as text. After 0.99.0 these are 0.99.1 and 0.100.0, and as text 0.100.0 comes first. The release script itself compares version numbers and was right.
- **Error class:** A test that starts from the version in the repository, so it first fails in the release pull request.
- **Guard:** The test sorts by number. The release pull request runs every test before it can merge.
