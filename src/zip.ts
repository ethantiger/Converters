import { Zip, ZipPassThrough } from 'fflate';

export interface ZipEntry { name: string; blob: Blob }

/** Stores without compressing: these formats are nearly all compressed already. */
export async function zip(entries: ZipEntry[]): Promise<Blob> {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let failure: Error | null = null;
  const archive = new Zip((err, chunk) => { if (err) failure = err; else parts.push(chunk as Uint8Array<ArrayBuffer>); });
  const used = new Set<string>();
  for (const { name, blob } of entries) {
    const file = new ZipPassThrough(uniqueName(name, used));
    archive.add(file);
    const reader = blob.stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      file.push(value ?? new Uint8Array(0), done);
      if (done) break;
    }
  }
  archive.end();
  if (failure) throw failure;
  return new Blob(parts, { type: 'application/zip' });
}

function uniqueName(name: string, used: Set<string>): string {
  const safe = name.replace(/[/\\]/g, '_');
  let candidate = safe;
  for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = safe.replace(/(\.[^.]*)?$/, ` (${n})$1`);
  used.add(candidate.toLowerCase());
  return candidate;
}
