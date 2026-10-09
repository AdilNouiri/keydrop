/** Joins the non-empty parts with the separator, trimming the whitespace around each part. */
export function joinParts(parts: readonly string[], separator = " "): string {
  return parts
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join(separator);
}
