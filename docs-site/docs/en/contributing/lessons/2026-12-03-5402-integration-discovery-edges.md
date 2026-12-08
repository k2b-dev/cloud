### Integration guards must follow selection and target semantics

- **What happened:** A package script could bypass the integration-discovery
  guard by omitting the test extension. The NATS inventory fixture requested
  three replicas on a single server when selected with the Nightly flag.
- **Root cause:** The guard recognized complete filenames, although Bun also
  accepts substring filters. The fixture inferred cluster size from job
  selection instead of the server's advertised peers.
- **Error class:** A test guard treats one invocation convention as the only
  supported input or target.
- **Guard:** Package-script tests include `.integration` and
  `.integration.test` filters as well as complete filenames, and preserve
  glob-based discovery. The inventory fixture requests up to three replicas
  according to advertised servers. Validate it on a single server with the
  Nightly flag and on a three-server cluster without that flag.
