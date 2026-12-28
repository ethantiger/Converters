import {
  ALL_FORMATS, AdtsOutputFormat, BlobSource, BufferTarget, Conversion, FlacOutputFormat, Input, MkvOutputFormat,
  MovOutputFormat, Mp3OutputFormat, Mp4OutputFormat, OggOutputFormat, Output as MediaOutput, Quality, StreamTarget,
  WavOutputFormat, WebMOutputFormat, canEncodeAudio,
  type AudioCodec, type OutputFormat, type VideoCodec,
} from 'mediabunny';
import { registerMp3Encoder } from '@mediabunny/mp3-encoder';
import { extOf, type Target } from '../formats';
import { runFfmpeg } from './ffmpeg';
import type { Context, Options, Output } from './types';

/**
 * Two engines. mediabunny drives the browser's hardware codecs and copies tracks that
 * already fit, so it is tried first. ffmpeg.wasm covers everything else, much more slowly.
 */
export async function convertMedia(files: File[], target: Target, ctx: Context): Promise<Output> {
  const plan = FAST[target.id];
  if (plan && extOf(files[0].name) !== 'gif') {
    try {
      const blob = await fastConvert(files, target, plan, ctx);
      if (blob) return { blob, ext: target.ext };
    } catch (err) {
      ctx.signal.throwIfAborted();
      console.warn('Hardware conversion failed, using ffmpeg instead:', err);
    }
  }
  if (!target.id.endsWith('-hevc')) return slowConvert(files, target, ctx);

  // ffmpeg.wasm has no HEVC encoder. Let it make a near-lossless H.264 copy for the hardware encoder to finish.
  const h264 = { ...target, id: 'mp4', ext: 'mp4' };
  const { blob: copy } = await slowConvert(files, h264, { ...ctx, options: { ...ctx.options, quality: 'high' } });
  const blob = await fastConvert([new File([copy], 'copy.mp4')], target, plan, ctx);
  if (!blob) throw new Error('This browser has no HEVC encoder. Use Chrome, Edge or Safari on a recent computer, or choose H.264.');
  return { blob, ext: target.ext };
}

interface FastPlan { format: () => OutputFormat; video?: VideoCodec; audio?: AudioCodec; audioOnly?: boolean }

const FAST: Record<string, FastPlan> = {
  mp4: { format: () => new Mp4OutputFormat(), video: 'avc', audio: 'aac' },
  'mp4-hevc': { format: () => new Mp4OutputFormat(), video: 'hevc', audio: 'aac' },
  mov: { format: () => new MovOutputFormat(), video: 'avc', audio: 'aac' },
  'mov-hevc': { format: () => new MovOutputFormat(), video: 'hevc', audio: 'aac' },
  webm: { format: () => new WebMOutputFormat(), video: 'vp9', audio: 'opus' },
  mkv: { format: () => new MkvOutputFormat() }, // MKV holds anything, so keep the original codecs
  mp3: { format: () => new Mp3OutputFormat(), audio: 'mp3', audioOnly: true },
  m4a: { format: () => new Mp4OutputFormat(), audio: 'aac', audioOnly: true },
  aac: { format: () => new AdtsOutputFormat(), audio: 'aac', audioOnly: true },
  wav: { format: () => new WavOutputFormat(), audio: 'pcm-s16', audioOnly: true },
  flac: { format: () => new FlacOutputFormat(), audio: 'flac', audioOnly: true },
  opus: { format: () => new OggOutputFormat(), audio: 'opus', audioOnly: true },
};

const LEVEL = { small: 'low', balanced: 'medium', high: 'very-high' } as const;
const AUDIO_KBPS = { small: 96, balanced: 192, high: 320 };
const OPUS_KBPS = { small: 64, balanced: 128, high: 192 };
const BIG = 400 * 1024 * 1024;

let mp3Ready: Promise<void> | undefined;

/** Returns null when this browser cannot carry over every track that matters. */
async function fastConvert(files: File[], target: Target, plan: FastPlan, ctx: Context): Promise<Blob | null> {
  if (plan.audio === 'mp3') await (mp3Ready ??= canEncodeAudio('mp3').then((ok) => { if (!ok) registerMp3Encoder(); }));

  const { options } = ctx;
  const inputs = files.map((file) => new Input({ formats: ALL_FORMATS, source: new BlobSource(file) }));
  const conversions: Conversion[] = [];
  const onAbort = () => { for (const c of conversions) void c.cancel(); };
  const total = files.reduce((n, f) => n + f.size, 0);
  const sink = total > BIG ? await diskSink() : null;
  const buffer = sink ? null : new BufferTarget();
  let finished = false;

  try {
    const output = new MediaOutput({ format: plan.format(), target: sink ? sink.target : buffer! });
    const shrink = options.quality === 'small';
    let videoTaken = false;
    let audioTaken = false;

    for (const input of inputs) {
      const conversion = await Conversion.init({
        input, output, composable: true, showWarnings: false,
        video: async (track, n) => {
          if (plan.audioOnly || videoTaken || n > 1) return { discard: true };
          videoTaken = true;
          const height = await track.getDisplayHeight();
          const resize = options.maxHeight > 0 && height > options.maxHeight;
          // Setting a quality forces a re-encode, so leave it out when the track can be copied as it is.
          const copy = !shrink && !resize && (!plan.video || plan.video === await track.getCodec());
          return {
            codec: plan.video,
            quality: copy ? undefined : new Quality(LEVEL[options.quality]),
            height: resize ? options.maxHeight : undefined,
          };
        },
        audio: async (track, n) => {
          if (audioTaken || n > 1) return { discard: true };
          audioTaken = true;
          const lossless = plan.audio === 'flac' || plan.audio?.startsWith('pcm');
          const kbps = plan.audio === 'opus' ? OPUS_KBPS : AUDIO_KBPS;
          const copy = lossless || (!shrink && (!plan.audio || plan.audio === await track.getCodec()));
          return { codec: plan.audio, quality: copy ? undefined : new Quality({ bitrate: kbps[options.quality] * 1000 }) };
        },
      });
      conversions.push(conversion);
      const lost = conversion.discardedTracks.some((d) =>
        d.reason !== 'discarded_by_user' && d.track.type !== 'subtitle' && !(plan.audioOnly && d.track.type === 'video'));
      if (lost) return null;
    }
    if (!conversions.some((c) => c.utilizedTracks.length)) return null;
    ctx.signal.throwIfAborted();
    ctx.signal.addEventListener('abort', onAbort);

    const fractions = conversions.map(() => 0);
    conversions.forEach((c, i) => {
      if (!c.utilizedTracks.length) { fractions[i] = 1; return; }
      c.onProgress = (p) => { fractions[i] = p; ctx.progress(Math.min(...fractions), 'Converting'); };
    });
    ctx.progress(0, 'Converting');
    await output.start();
    await Promise.all(conversions.filter((c) => c.utilizedTracks.length).map((c) => c.execute()));
    await output.finalize();
    ctx.signal.throwIfAborted();
    const blob = sink ? await sink.read(target.mime) : new Blob([buffer!.buffer!], { type: target.mime });
    finished = true;
    return blob;
  } finally {
    ctx.signal.removeEventListener('abort', onAbort);
    if (!finished) {
      onAbort();
      await sink?.discard();
    }
    for (const input of inputs) input.dispose();
  }
}

/** Large results go to the browser's private disk area instead of memory. */
async function diskSink() {
  try {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('converted', { create: true });
    const name = crypto.randomUUID();
    const handle = await dir.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    return {
      target: new StreamTarget(writable, { chunked: true }),
      read: async (type: string) => (await handle.getFile()).slice(0, undefined, type),
      discard: async () => {
        await writable.abort().catch(() => {});
        await dir.removeEntry(name).catch(() => {});
      },
    };
  } catch {
    return null; // no private disk area here; fall back to memory
  }
}

const EVEN = 'pad=ceil(iw/2)*2:ceil(ih/2)*2';

function encoderArgs(id: string, o: Options): string[] {
  const pick = <T>(small: T, balanced: T, high: T) => ({ small, balanced, high })[o.quality];
  const filters = [...(o.maxHeight ? [`scale=-2:'min(ih,${o.maxHeight})'`] : []), EVEN];
  const picture = ['-vf', filters.join(','), '-pix_fmt', 'yuv420p'];
  const kbps = `${AUDIO_KBPS[o.quality]}k`;
  const aac = ['-c:a', 'aac', '-b:a', kbps];
  const h264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(pick(29, 23, 18)), ...picture, ...aac];
  const q = String(pick(9, 5, 2));

  switch (id) {
    case 'mp4': case 'mov': return [...h264, '-movflags', '+faststart'];
    case 'mkv': case 'ts': case 'flv': return [...h264, ...(id === 'flv' ? ['-ar', '44100'] : [])];
    case 'webm': return ['-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '5', '-b:v', pick('1M', '3M', '8M'), '-crf', String(pick(36, 20, 8)), ...picture, '-c:a', 'libopus', '-b:a', `${OPUS_KBPS[o.quality]}k`];
    case 'avi': return ['-c:v', 'mpeg4', '-vtag', 'xvid', '-q:v', q, ...picture, '-c:a', 'libmp3lame', '-b:a', kbps];
    // These two only accept standard frame rates.
    case 'mpg': return ['-c:v', 'mpeg2video', '-q:v', q, '-r', '30', ...picture, '-c:a', 'mp2', '-b:a', '192k', '-ar', '48000', '-ac', '2'];
    case 'wmv': return ['-c:v', 'wmv2', '-q:v', q, '-r', '30', ...picture, '-c:a', 'wmav2', '-b:a', '192k', '-ac', '2'];
    case 'gif': {
      const height = Math.min(o.maxHeight || Infinity, pick(240, 360, 540));
      return ['-an', '-vf', `fps=${pick(10, 12, 15)},scale=-2:'min(ih,${height})':flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`, '-loop', '0'];
    }
    case 'mp3': return ['-vn', '-c:a', 'libmp3lame', '-b:a', kbps];
    case 'm4a': case 'aac': return ['-vn', ...aac];
    case 'wav': return ['-vn', '-c:a', 'pcm_s16le'];
    case 'aiff': return ['-vn', '-c:a', 'pcm_s16be'];
    case 'flac': return ['-vn', '-c:a', 'flac'];
    case 'ogg': return ['-vn', '-c:a', 'libvorbis', '-q:a', String(pick(2, 5, 8))];
    case 'opus': return ['-vn', '-c:a', 'libopus', '-b:a', `${OPUS_KBPS[o.quality]}k`];
    case 'wma': return ['-vn', '-c:a', 'wmav2', '-b:a', '192k', '-ac', '2'];
    default: throw new Error(`No encoder for ${id}`);
  }
}

async function slowConvert(files: File[], target: Target, ctx: Context): Promise<Output> {
  ctx.progress(null, 'Converting in software');
  const data = await runFfmpeg({
    files,
    args: (paths) => [...paths.flatMap((p) => ['-i', p]), ...encoderArgs(target.id, ctx.options)],
    output: `out.${target.ext}`,
    signal: ctx.signal,
    onProgress: (f) => ctx.progress(f, 'Converting in software'),
  });
  return { ext: target.ext, blob: new Blob([data], { type: target.mime }) };
}
