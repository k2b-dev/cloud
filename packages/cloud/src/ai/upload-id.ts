const ids = new WeakMap<File, string>();

/** The ID under which this file is uploaded, whoever uploads it: the server stores a second attempt only once. */
export const aiUploadId = (file: File): string => {
  const id = ids.get(file) ?? crypto.randomUUID();
  ids.set(file, id);
  return id;
};

/** One attachment is one upload, also when somebody attaches the same file twice. */
export const ownUpload = (file: File): File =>
  ids.has(file) ? new File([file], file.name, { type: file.type, lastModified: file.lastModified }) : file;
