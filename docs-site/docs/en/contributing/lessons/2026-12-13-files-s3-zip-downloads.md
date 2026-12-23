### ZIP downloads still needed Filegate for S3 folders

- **What happened:** A local user or a visitor with a download link could read one S3 file but could not download a folder as a ZIP without a Filegate server.
- **Root cause:** Both archive actions asked the Filegate client for a lease even when the selected base used S3.
- **Error class:** A bulk operation bypasses the storage selection used for individual files.
- **Guard:** `s3-archive.integration.test.ts` downloads private and shared ZIPs with no Filegate URL, checks their contents and denies issued leases after access changes.
