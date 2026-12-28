import type { Kind, Target } from './formats';
import type { Context, Output } from './engines/types';

/** Engines are large, so each is loaded the first time it is needed. */
export async function convert(files: File[], kind: Kind, target: Target, ctx: Context): Promise<Output> {
  ctx.progress(null, 'Loading converter');
  if (kind === 'video' || kind === 'audio' || (kind === 'image' && target.kind === 'video')) {
    return (await import('./engines/media')).convertMedia(files, target, ctx);
  }
  if (kind === 'image') return (await import('./engines/image')).convertImage(files[0], target, ctx);
  if (kind === 'document') return (await import('./engines/document')).convertDocument(files[0], target, ctx);
  return (await import('./engines/data')).convertData(files[0], target, ctx);
}
