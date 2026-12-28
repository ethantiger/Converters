import { WorkerClient } from './worker-client';
import type { MagickRequest, MagickResult } from './magick.worker';
import type { Context, Output } from './types';
import { encodeHeic } from './heic';
import { extOf, type Target } from '../formats';

const magick = new WorkerClient(() => new Worker(new URL('./magick.worker.ts', import.meta.url), { type: 'module' }));

const QUALITY = { small: 60, balanced: 82, high: 94 };
const HEIC_QUANTIZER = { small: 34, balanced: 26, high: 18 };

export async function convertImage(file: File, target: Target, ctx: Context): Promise<Output> {
  ctx.progress(null, 'Converting');
  let ext = extOf(file.name);
  let source: Blob = file;
  if (ext === 'svg' || file.type === 'image/svg+xml') { source = await rasterizeSvg(file); ext = 'png'; }

  const bytes = new Uint8Array(await source.arrayBuffer());
  const heic = target.id === 'heic';
  const request: MagickRequest = {
    bytes, ext,
    target: heic ? 'rgba' : target.id,
    // For PNG this number means compression effort, not fidelity: it is always lossless.
    quality: target.id === 'png' ? 75 : QUALITY[ctx.options.quality],
    stripMetadata: ctx.options.stripMetadata,
  };
  const result = await magick.call<MagickResult>(request, ctx.signal, [bytes.buffer]).catch((err: Error) => {
    if (/NoDecodeDelegate|CorruptImage|ImproperImageHeader|InsufficientImageData/i.test(err.message)) {
      throw new Error('This image is damaged, or is not the type its name says it is.');
    }
    throw err;
  });
  if (heic) {
    const pixels = { data: result.bytes, width: result.width, height: result.height };
    return { ext: 'heic', blob: await encodeHeic(pixels, result.icc, HEIC_QUANTIZER[ctx.options.quality], ctx.signal) };
  }
  return { ext: target.ext, blob: new Blob([result.bytes as Uint8Array<ArrayBuffer>], { type: target.mime }) };
}

/** The browser's own SVG renderer is far more complete than ImageMagick's. */
async function rasterizeSvg(file: File): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([file], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => { throw new Error('This SVG could not be drawn'); });
    const w = img.naturalWidth || 1024;
    const h = img.naturalHeight || 1024;
    const scale = Math.max(1, 1024 / Math.max(w, h)); // small icons stay sharp
    const canvas = new OffscreenCanvas(Math.round(w * scale), Math.round(h * scale));
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await canvas.convertToBlob({ type: 'image/png' });
  } finally {
    URL.revokeObjectURL(url);
  }
}
