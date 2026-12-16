### A warm local cache hid multi-megabyte page transfers

- **What happened:** Switching apps on a development server downloaded identical styles under different addresses. A cold browser also fetched uncompressed scripts.
- **Root cause:** The shared style URLs included app start times. Development builds had no current compressed siblings.
- **Error class:** A development server invalidates unchanged shared assets and transfers full representations on a cache miss.
- **Guard:** The stylesheet and adapter tests check stable addresses, gzip negotiation, unchanged response bytes, validators and rebuilds. Measure transfers with both an empty cache and a warm cache.
