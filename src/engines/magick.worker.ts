import {
  AlphaAction, ImageMagick, MagickColors, MagickFormat, MagickGeometry, MagickReadSettings, initializeImageMagick,
  type IMagickImage, type IMagickImageCollection,
} from '@imagemagick/magick-wasm';
import wasmUrl from '@imagemagick/magick-wasm/magick.wasm?url';
import { serve } from './worker-client';

export interface MagickRequest {
  bytes: Uint8Array;
  ext: string;
  /** 'rgba' returns raw pixels for the HEIC encoder. */
  target: string;
  quality: number;
  stripMetadata: boolean;
}
export interface MagickResult { bytes: Uint8Array; width: number; height: number; icc: Uint8Array | null; frames: number }

const FORMATS: Record<string, MagickFormat> = {
  jpg: MagickFormat.Jpeg, png: MagickFormat.Png, webp: MagickFormat.WebP, avif: MagickFormat.Avif, gif: MagickFormat.Gif,
  tiff: MagickFormat.Tiff, bmp: MagickFormat.Bmp, ico: MagickFormat.Ico, jxl: MagickFormat.Jxl, jp2: MagickFormat.Jp2,
  psd: MagickFormat.Psd, tga: MagickFormat.Tga, qoi: MagickFormat.Qoi, ppm: MagickFormat.Ppm, pdf: MagickFormat.Pdf,
};
// Formats whose bytes do not identify them reliably (camera RAW looks like TIFF, TGA has no signature).
const HINTS: Record<string, MagickFormat> = {
  tga: MagickFormat.Tga, dng: MagickFormat.Dng, cr2: MagickFormat.Cr2, cr3: MagickFormat.Cr3, nef: MagickFormat.Nef,
  arw: MagickFormat.Arw, raf: MagickFormat.Raf, orf: MagickFormat.Orf, rw2: MagickFormat.Rw2, pcx: MagickFormat.Pcx,
};
const OPAQUE = new Set(['jpg', 'bmp', 'ppm', 'pdf', 'rgba']);
const ANIMATED = new Set(['gif', 'webp']);
const PAGED = new Set(['pdf', 'tiff']);

let ready: Promise<void> | undefined;

serve<MagickRequest, MagickResult>(async (req) => {
  await (ready ??= fetch(wasmUrl).then((r) => r.arrayBuffer()).then((b) => initializeImageMagick(new Uint8Array(b))));

  const settings = new MagickReadSettings();
  const hint = HINTS[req.ext];
  if (hint) settings.format = hint;

  const result = ImageMagick.readCollection(req.bytes, settings, (images) => {
    if (!images.length) throw new Error('No image was found in this file');
    const source = images[0].format;
    const animated = source === MagickFormat.Gif || source === MagickFormat.WebP;
    // Animation frames can be partial; rebuild each one in full before re-encoding.
    if (animated && images.length > 1) images.coalesce();
    // Only animations and multi-page documents mean anything as a sequence. PSD and
    // ICO files hold layers or sizes, and there the merged or largest image is wanted.
    const keepAll = images.length > 1 && ((animated && ANIMATED.has(req.target)) ||
      (source === MagickFormat.Tiff && PAGED.has(req.target)));

    if (keepAll) {
      for (const image of images) prepare(image, req);
      return finish(images, req);
    }
    const best = source === MagickFormat.Ico
      ? images.reduce((a, b) => (b.width > a.width ? b : a))
      : images[0];
    prepare(best, req);
    return finish(best, req);
  });
  const transfer = [result.bytes.buffer as ArrayBuffer];
  return { result, transfer };
});

function prepare(image: IMagickImage, req: MagickRequest) {
  image.autoOrient();
  if (req.stripMetadata) {
    // PNG also stores EXIF fields as text, so the attributes read from them must go too.
    // The color profile stays: it is not personal, and colors would shift without it.
    // (strip() is no use here, as it makes the PNG writer drop the color profile.)
    for (const name of image.profileNames) if (name !== 'icc' && name !== 'icm') image.removeProfile(name);
    for (const name of image.attributeNames) image.removeAttribute(name);
  }
  if (OPAQUE.has(req.target) && image.hasAlpha) {
    image.backgroundColor = MagickColors.White;
    image.alpha(AlphaAction.Remove);
    image.alpha(AlphaAction.Off);
  }
  if (req.target === 'ico' && (image.width > 256 || image.height > 256)) image.resize(new MagickGeometry(256, 256));
  image.quality = req.quality;
  if (req.target === 'avif') image.settings.setDefine('heic:speed', '8');
  if (req.target === 'webp') image.settings.setDefine('webp:method', '4');
}

function finish(source: IMagickImage | IMagickImageCollection, req: MagickRequest): MagickResult {
  const first = 'length' in source ? source[0] : source;
  const frames = 'length' in source ? source.length : 1;
  const { width, height } = first;
  if (req.target === 'rgba') {
    const bytes = first.getPixels((p) => p.toByteArray(0, 0, width, height, 'RGBA'));
    if (!bytes) throw new Error('Could not read the pixels of this image');
    const icc = first.getProfile('icc')?.data;
    return { bytes, width, height, icc: icc ? icc.slice() : null, frames };
  }
  // write() hands out a view into wasm memory, so copy it before the callback returns.
  const bytes = source.write(FORMATS[req.target], (data) => data.slice());
  return { bytes, width, height, icc: null, frames };
}
