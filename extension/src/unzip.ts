/**
 * Reads chosen files out of a ZIP archive in the browser, so a LinkedIn
 * export can be chosen whole and only the needed CSVs leave the device.
 * Supports stored and deflated entries, with sizes bounded.
 */
export async function readZipEntries(
  file: Blob,
  wanted: (name: string) => boolean,
  maxEntryBytes = 240000,
): Promise<{ name: string; contents: string }[]> {
  if (file.size > 60 * 1024 * 1024)
    throw new Error("That archive is too large. Choose the CSV files instead.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  // The end-of-central-directory record is in the last 64 KB.
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("That file is not a readable ZIP archive.");
  const count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  const out: { name: string; contents: string }[] = [];
  const decoder = new TextDecoder();
  for (let n = 0; n < count && offset + 46 <= bytes.length; n++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compressed = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extra = view.getUint16(offset + 30, true);
    const comment = view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    const name = decoder.decode(
      bytes.subarray(offset + 46, offset + 46 + nameLength),
    );
    offset += 46 + nameLength + extra + comment;
    const base = name.split("/").pop() ?? "";
    if (!wanted(base) || size > maxEntryBytes || local + 30 > bytes.length)
      continue;
    const start =
      local +
      30 +
      view.getUint16(local + 26, true) +
      view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + compressed);
    let contents: Uint8Array;
    if (method === 0) contents = data;
    else if (method === 8) {
      const stream = new Blob([data])
        .stream()
        .pipeThrough(new DecompressionStream("deflate-raw"));
      contents = new Uint8Array(await new Response(stream).arrayBuffer());
    } else continue;
    if (contents.length > maxEntryBytes) continue;
    out.push({ name: base, contents: decoder.decode(contents) });
  }
  return out;
}
