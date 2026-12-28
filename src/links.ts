import type { Context } from './engines/types';

const HEADERS = { 'x-converters': '1' };

export async function helperReady(): Promise<boolean> {
  try {
    const res = await fetch('/api/status', { headers: HEADERS });
    return res.ok && (await res.json()).ready === true;
  } catch { return false; }
}

const SITES = /(^|\.)(youtube\.com|youtu\.be|instagram\.com|tiktok\.com)$/;
export function parseLink(text: string): string | null {
  try {
    const url = new URL(/^https?:/i.test(text.trim()) ? text.trim() : `https://${text.trim()}`);
    return SITES.test(url.hostname) ? url.href : null;
  } catch { return null; }
}

/** Resolves to one file, or two when the site keeps picture and sound apart. */
export async function fetchLink(
  url: string, audioOnly: boolean, ctx: Context, onTitle: (title: string) => void,
): Promise<File[]> {
  ctx.progress(null, 'Looking up the link');
  const res = await fetch('/api/download', {
    method: 'POST', headers: { ...HEADERS, 'content-type': 'application/json' }, signal: ctx.signal,
    body: JSON.stringify({ url, audioOnly, maxHeight: ctx.options.maxHeight }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? 'The download helper is not responding');

  let done: { id: string; files: { ext: string }[] } | null = null;
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  for (;;) {
    const { done: end, value } = await reader.read();
    if (end) break;
    const lines = (rest + value).split('\n');
    rest = lines.pop()!;
    for (const line of lines) {
      const event = JSON.parse(line);
      if (event.type === 'info') onTitle(event.title);
      else if (event.type === 'progress') ctx.progress(event.fraction, 'Downloading');
      else if (event.type === 'error') throw new Error(event.error);
      else if (event.type === 'done') done = event;
    }
  }
  if (!done) throw new Error('The download stopped early. Is the app still running?');

  try {
    const files: File[] = [];
    for (const [i, { ext }] of done.files.entries()) {
      const part = await fetch(`/api/job/${done.id}/${i}`, { headers: HEADERS, signal: ctx.signal });
      if (!part.ok) throw new Error('The downloaded file could not be read');
      files.push(new File([await part.blob()], `source.${ext}`));
    }
    return files;
  } finally {
    void fetch(`/api/job/${done.id}`, { method: 'DELETE', headers: HEADERS }).catch(() => {});
  }
}
