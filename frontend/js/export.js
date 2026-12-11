/**
 * Puts the pages of `GET /v1/export` together into the one document docs/EXPORT.md describes.
 * `getPage(cursor)` fetches a page (`null` for the first).
 */
export async function collectExport(getPage) {
  const { next_cursor: first, ...whole } = await getPage(null);
  let cursor = first;
  while (cursor) {
    const page = await getPage(cursor);
    whole.history.push(...page.history);
    cursor = page.next_cursor;
  }
  return whole;
}
