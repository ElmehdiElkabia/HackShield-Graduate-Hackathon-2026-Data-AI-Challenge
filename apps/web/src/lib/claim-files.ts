export const MAX_FILES = 6;
export const MAX_BYTES = 10 * 1024 * 1024;
export const ACCEPT_FILES = ".jpg,.jpeg,.png,.webp,.svg,.pdf,.txt";

export function fileIssue(file: File) {
  if (!/^([^/\\\x00-\x1f]+)\.(jpe?g|png|webp|svg|pdf|txt)$/i.test(file.name)) return "unsupported filename or type";
  if (file.size > MAX_BYTES) return "larger than 10 MiB";
  return null;
}
