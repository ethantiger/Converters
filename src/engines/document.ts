import { WorkerClient } from './worker-client';
import type { PandocRequest } from './pandoc.worker';
import type { Context, Output } from './types';
import { baseOf, extOf, type Target } from '../formats';
import { zip } from '../zip';

const pandoc = new WorkerClient(() => new Worker(new URL('./pandoc.worker.ts', import.meta.url), { type: 'module' }));

const READERS: Record<string, string> = {
  docx: 'docx', odt: 'odt', rtf: 'rtf', epub: 'epub', html: 'html', htm: 'html', md: 'markdown', markdown: 'markdown',
  tex: 'latex', rst: 'rst', org: 'org', typ: 'typst', ipynb: 'ipynb', csv: 'csv',
};
const WRITERS: Record<string, string> = { md: 'gfm', txt: 'plain', tex: 'latex', typ: 'typst' };

export async function convertDocument(file: File, target: Target, ctx: Context): Promise<Output> {
  const ext = extOf(file.name);
  if (ext === 'pdf') return convertPdf(file, target, ctx);
  if (ext === 'txt' || ext === 'text') return write(plainText(await file.text()), 'json', baseOf(file.name), target, ctx);
  return write(file, READERS[ext], baseOf(file.name), target, ctx);
}

export async function write(input: Blob, from: string, title: string, target: Target, ctx: Context): Promise<Output> {
  ctx.progress(null, 'Converting');
  const request: PandocRequest = { input, from, to: WRITERS[target.id] ?? target.id, ext: target.ext, title };
  const blob = await pandoc.call<Blob>(request, ctx.signal);
  return { ext: target.ext, blob: new Blob([blob], { type: target.mime }) };
}

/** Pandoc has no plain-text reader (Markdown would eat * and #), so build its document tree directly. */
function plainText(text: string): Blob {
  const inline = (line: string) => line.trim().split(/\s+/).flatMap((c, i) => (i ? [{ t: 'Space' }, { t: 'Str', c }] : [{ t: 'Str', c }]));
  const blocks = text.replace(/\r\n?/g, '\n').split(/\n\s*\n/).filter((p) => p.trim()).map((p) => ({
    t: 'Para',
    c: p.trim().split('\n').flatMap((line, i) => (i ? [{ t: 'LineBreak' }, ...inline(line)] : inline(line))),
  }));
  return new Blob([JSON.stringify({ 'pandoc-api-version': [1, 23, 1], meta: {}, blocks })]);
}

async function convertPdf(file: File, target: Target, ctx: Context): Promise<Output> {
  ctx.progress(null, 'Reading PDF');
  const pdfjs = await import('pdfjs-dist');
  const { default: workerUrl } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const asset = (dir: string) => new URL(`pdfjs/${dir}/`, document.baseURI).href;
  const task = pdfjs.getDocument({
    data: await file.arrayBuffer(),
    cMapUrl: asset('cmaps'), cMapPacked: true, standardFontDataUrl: asset('standard_fonts'), wasmUrl: asset('wasm'), iccUrl: asset('iccs'),
  });
  try {
    const pdf = await task.promise.catch((err) => {
      throw new Error(err?.name === 'PasswordException' ? 'This PDF is password protected. Remove the password first.' : 'This PDF could not be opened. It may be damaged.');
    });
    const pages: Blob[] = [];
    let text = '';
    for (let n = 1; n <= pdf.numPages; n++) {
      ctx.signal.throwIfAborted();
      ctx.progress((n - 1) / pdf.numPages, `Page ${n} of ${pdf.numPages}`);
      const page = await pdf.getPage(n);
      if (target.kind === 'image') {
        const base = page.getViewport({ scale: 1 });
        const dpi = { small: 110, balanced: 200, high: 300 }[ctx.options.quality];
        const scale = Math.min(dpi / 72, 8000 / Math.max(base.width, base.height));
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport }).promise;
        const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, target.mime, { small: 0.7, balanced: 0.88, high: 0.95 }[ctx.options.quality]));
        if (!blob || blob.type !== target.mime) throw new Error(`This browser cannot write ${target.label}. Try PNG.`);
        pages.push(blob);
      } else {
        const { items } = await page.getTextContent();
        let lastY: number | null = null;
        let height = 0;
        for (const item of items) {
          if (!('str' in item)) continue;
          const y = item.transform[5];
          // A gap clearly larger than one line is taken as a new paragraph.
          if (lastY !== null && Math.abs(lastY - y) > (height || item.height) * 1.9) text += '\n\n';
          text += item.str + (item.hasEOL ? '\n' : '');
          if (item.str.trim()) { lastY = y; height = item.height; }
        }
        text += '\n\n';
      }
      page.cleanup();
    }
    if (target.kind === 'image') {
      if (pages.length === 1) return { ext: target.ext, blob: pages[0] };
      const digits = String(pages.length).length;
      const blob = await zip(pages.map((blob, i) => ({ name: `${baseOf(file.name)}-${String(i + 1).padStart(digits, '0')}.${target.ext}`, blob })));
      return { ext: 'zip', blob, note: `${pages.length} pages` };
    }
    if (!text.trim()) throw new Error('This PDF holds only scanned pictures, so there is no text to extract. Convert it to PNG instead.');
    if (target.id === 'txt') return { ext: 'txt', blob: new Blob([`${text.trim()}\n`], { type: target.mime }) };
    // Lines wrapped by the page become flowing paragraphs again.
    const flowing = text.split(/\n\s*\n/).map((p) => p.replace(/-\n(?=\p{Ll})/gu, '').replace(/\s*\n\s*/g, ' ')).join('\n\n');
    return await write(plainText(flowing), 'json', baseOf(file.name), target, ctx);
  } finally {
    await task.destroy();
  }
}
