import { FFmpeg, FFFSType } from '@ffmpeg/ffmpeg';
import coreURL from '@ffmpeg/core?url';
import wasmURL from '@ffmpeg/core/wasm?url';

let instance: FFmpeg | null = null;

async function load(): Promise<FFmpeg> {
  if (instance?.loaded) return instance;
  const ff = new FFmpeg();
  await ff.load({ coreURL: new URL(coreURL, location.href).href, wasmURL: new URL(wasmURL, location.href).href });
  return (instance = ff);
}

export interface FfmpegJob {
  /** Mounted read-only without copying them into wasm memory. */
  files: File[];
  /** Receives the mounted path of each file. */
  args(paths: string[]): string[];
  output: string;
  signal: AbortSignal;
  onProgress?(fraction: number): void;
}

export async function runFfmpeg(job: FfmpegJob): Promise<Uint8Array<ArrayBuffer>> {
  job.signal.throwIfAborted();
  const ff = await load();
  job.signal.throwIfAborted();

  const log: string[] = [];
  let duration = 0;
  const onLog = ({ message }: { message: string }) => {
    log.push(message);
    if (log.length > 60) log.shift();
    const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(message);
    if (d) duration = Math.max(duration, +d[1] * 3600 + +d[2] * 60 + +d[3]);
    const p = /time=(\d+):(\d+):([\d.]+)/.exec(message);
    if (p && duration) job.onProgress?.(Math.min(1, (+p[1] * 3600 + +p[2] * 60 + +p[3]) / duration));
  };
  const discard = () => { ff.terminate(); if (instance === ff) instance = null; };
  job.signal.addEventListener('abort', discard);
  ff.on('log', onLog);

  try {
    await ff.createDir('/in');
    // Plain names: the originals may hold characters ffmpeg treats as patterns.
    const blobs = job.files.map((file, i) => ({ name: `f${i}${/\.[a-z0-9]+$/i.exec(file.name)?.[0].toLowerCase() ?? ''}`, data: file }));
    await ff.mount(FFFSType.WORKERFS, { blobs }, '/in');
    const code = await ff.exec(['-hide_banner', '-y', ...job.args(blobs.map((b) => `/in/${b.name}`)), job.output]);
    if (code !== 0) throw new Error(explain(log));
    const data = (await ff.readFile(job.output)) as Uint8Array<ArrayBuffer>;
    if (!data.length) throw new Error(explain(log));
    await ff.deleteFile(job.output);
    await ff.unmount('/in');
    await ff.deleteDir('/in');
    return data;
  } catch (err) {
    discard();
    job.signal.throwIfAborted();
    if (/memory|out of bounds|abort/i.test(String(err))) {
      throw new Error('This file needs more memory than the browser allows for this format. Try MP4, MOV or WebM.');
    }
    throw err;
  } finally {
    ff.off('log', onLog);
    job.signal.removeEventListener('abort', discard);
  }
}

function explain(log: string[]): string {
  const all = log.join('\n');
  if (/does not contain any stream|matches no streams/.test(all)) return 'This file has no track that fits the chosen format (for example, a video with no sound).';
  if (/Invalid data found|moov atom not found/.test(all)) return 'This file is damaged, or is not the type its name says it is.';
  const line = log.findLast((l) => /error|invalid|unsupported|unknown|could not/i.test(l));
  return line ? `ffmpeg: ${line.trim()}` : 'ffmpeg could not convert this file';
}
