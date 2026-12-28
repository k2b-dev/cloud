export class FilesError extends Error {
  /** The message that says more than the one of the code, which stays the same for programs. */
  readonly text?: string;
  constructor(
    public readonly code: string,
    public readonly status: 400 | 403 | 404 | 409 | 410 | 500 | 503 = 400,
    options?: ErrorOptions & { text?: string },
  ) {
    super(code, options);
    this.text = options?.text;
    this.name = "FilesError";
  }
}
