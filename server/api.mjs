// The one part a browser cannot do alone: YouTube, Instagram and TikTok refuse requests
// from other web pages. This runs yt-dlp on your own machine and hands the untouched
// tracks to the page, which does the merging and converting.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync, rmSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const BIN = path.join(ROOT, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin');
const EXE = process.platform === 'win32' ? '.exe' : '';
const SITES = ['youtube.com', 'youtu.be', 'instagram.com', 'tiktok.com'];
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const MAX_AGE = 60 * 60 * 1000;

/** id -> { dir, created, files } */
const jobs = new Map();

const tool = (name) => { const local = path.join(BIN, name + EXE); return existsSync(local) ? local : name; };

export function isAllowedUrl(value) {
  try {
    const { protocol, hostname } = new URL(value);
    return /^https?:$/.test(protocol) && SITES.some((s) => hostname === s || hostname.endsWith(`.${s}`));
  } catch { return false; }
}

/** Returns true when the request was for the helper. */
export async function handleApi(req, res) {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (!pathname.startsWith('/api/')) return false;

  // Other web pages must not be able to drive this. The Host check stops DNS rebinding, and the
  // custom header cannot be sent cross-origin without a preflight, which is never granted.
  const { host = '', origin } = req.headers;
  const foreign = !LOCAL_HOST.test(host) || (origin && origin !== `http://${host}`) || req.headers['x-converters'] !== '1';
  if (foreign) return send(res, 403, { error: 'Requests are only accepted from the app itself' });

  try {
    const file = /^\/api\/job\/([\w-]+)\/(\d)$/.exec(pathname);
    const job = /^\/api\/job\/([\w-]+)$/.exec(pathname);
    if (req.method === 'GET' && pathname === '/api/status') return await status(res);
    if (req.method === 'POST' && pathname === '/api/download') return await download(req, res);
    if (req.method === 'GET' && file) return sendFile(res, jobs.get(file[1])?.files[file[2]]);
    if (req.method === 'DELETE' && job) { await drop(job[1]); return send(res, 200, {}); }
    return send(res, 404, { error: 'Not found' });
  } catch (err) {
    if (res.headersSent) { res.end(); return true; }
    return send(res, err.status ?? 500, { error: err.message });
  }
}

function send(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  return true;
}

async function status(res) {
  try {
    const version = (await run(['--version'], {})).trim();
    return send(res, 200, { ready: true, version });
  } catch {
    return send(res, 200, { ready: false });
  }
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10_000) throw Object.assign(new Error('Request too large'), { status: 413 });
  }
  try { return JSON.parse(body); } catch { throw Object.assign(new Error('Bad request'), { status: 400 }); }
}

async function download(req, res) {
  const { url, audioOnly, maxHeight } = await readJson(req);
  if (typeof url !== 'string' || !isAllowedUrl(url)) {
    return send(res, 400, { error: 'Paste a YouTube, Instagram or TikTok link.' });
  }
  await sweep();
  const id = randomUUID();
  const dir = await mkdtemp(path.join(tmpdir(), 'converters-'));
  jobs.set(id, { dir, created: Date.now(), files: [] });

  const abort = new AbortController();
  let finished = false;
  res.on('close', () => { if (!finished) { abort.abort(); void drop(id); } });
  res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
  const emit = (event) => res.write(`${JSON.stringify(event)}\n`);

  try {
    // H.264 first at any given size: it plays everywhere and usually needs no re-encoding.
    const height = Number.isInteger(maxHeight) && maxHeight > 0 ? `res:${maxHeight}` : 'res';
    const cookies = process.env.COOKIES_FROM_BROWSER ? ['--cookies-from-browser', process.env.COOKIES_FROM_BROWSER] : [];
    const json = await run([
      ...cookies, '-J', '--no-playlist', '--playlist-items', '1',
      '-f', audioOnly ? 'ba/b' : 'bv*+ba/b', '-S', `${height},vcodec:h264,acodec:aac`, '--', url,
    ], { signal: abort.signal });
    let info = JSON.parse(json);
    if (info.entries) info = info.entries[0];
    if (!info) throw new Error('There is no video at that link.');
    if (info.is_live) throw new Error('This is a live stream. Try again once it has ended.');
    const formats = info.requested_formats ?? [info];
    emit({ type: 'info', title: info.title || 'video' });

    const infoFile = path.join(dir, 'info.json');
    const media = path.join(dir, 'media');
    await mkdir(media);
    await writeFile(infoFile, JSON.stringify(info));
    // The comma asks for separate files, so no native ffmpeg is needed to merge them.
    let part = -1;
    await run([
      ...cookies, '--load-info-json', infoFile, '-f', formats.map((f) => f.format_id).join(','),
      '-P', media, '-o', '%(format_id)s.%(ext)s', '--no-mtime', '--fixup', 'never', '--newline', '--progress',
      '--progress-template', 'download:@ %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s',
    ], {
      signal: abort.signal,
      onLine(line) {
        if (line.startsWith('[download] Destination')) part++;
        const m = /^@ (\S+) (\S+) (\S+)/.exec(line);
        const size = m && (Number(m[2]) || Number(m[3]));
        if (size) emit({ type: 'progress', fraction: (Math.max(part, 0) + Math.min(1, Number(m[1]) / size)) / formats.length });
      },
    });

    const names = await readdir(media);
    const files = formats.map((f) => names.find((n) => n.startsWith(`${f.format_id}.`))).filter(Boolean);
    if (!files.length) throw new Error('The site returned no file.');
    const job = jobs.get(id);
    job.files = files.map((n) => path.join(media, n));
    emit({ type: 'done', id, files: files.map((n) => ({ ext: path.extname(n).slice(1) })) });
    finished = true;
  } catch (err) {
    if (!abort.signal.aborted) emit({ type: 'error', error: friendly(err.message) });
    finished = true;
    await drop(id);
  }
  res.end();
  return true;
}

function friendly(message) {
  if (/ENOENT/.test(message)) return 'The downloader is not installed. Run "npm run setup" in the project folder.';
  if (/login|log in|cookies|empty media response|rate-limit|not a bot/i.test(message)) {
    return 'The site wants you to be signed in for this one. See "Private or blocked links" in the README.';
  }
  if (/IP address is blocked/i.test(message)) return 'The site blocks this video from your network. Another connection may work.';
  if (/private/i.test(message)) return 'This video is private.';
  if (/no video|no formats|Unsupported URL/i.test(message)) return 'There is no downloadable video at that link.';
  return message.replace(/^[\w-]+: /, '');
}

function run(args, { signal, onLine }) {
  return new Promise((resolve, reject) => {
    // No shell is involved, and '--' before the link means it can never be read as an option.
    const child = spawn(tool('yt-dlp'), ['--ignore-config', '--no-warnings', '--js-runtimes', `deno:${tool('deno')}`, ...args], { signal });
    let out = '';
    let err = '';
    let rest = '';
    child.stdout.setEncoding('utf8').on('data', (d) => {
      if (!onLine) { out += d; return; }
      const lines = (rest + d).split('\n');
      rest = lines.pop();
      lines.forEach(onLine);
    });
    child.stderr.setEncoding('utf8').on('data', (d) => { err = (err + d).slice(-4000); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) return resolve(out);
      const line = err.split('\n').findLast((l) => l.startsWith('ERROR:'));
      reject(new Error(line ? line.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?/, '') : 'The download failed'));
    });
  });
}

async function sendFile(res, file) {
  if (!file) return send(res, 404, { error: 'That download has expired' });
  const { size } = await stat(file);
  res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': size });
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
  return true;
}

async function drop(id) {
  const job = jobs.get(id);
  jobs.delete(id);
  if (job) await rm(job.dir, { recursive: true, force: true });
}

async function sweep() {
  for (const [id, job] of jobs) if (Date.now() - job.created > MAX_AGE) await drop(id);
}

process.on('exit', () => { for (const job of jobs.values()) rmSync(job.dir, { recursive: true, force: true }); });
