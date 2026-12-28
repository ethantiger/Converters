// Installs (or updates) yt-dlp and the JavaScript runtime it needs for YouTube, inside this project only.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const windows = process.platform === 'win32';
const run = (cmd, args) => spawnSync(cmd, args, { stdio: 'inherit' }).status === 0;
const recent = (cmd) => spawnSync(cmd, ['-c', 'import sys; sys.exit(sys.version_info < (3, 10))']).status === 0;
const python = path.join('.venv', windows ? 'Scripts/python.exe' : 'bin/python');

if (!existsSync(python)) {
  const base = ['python3', 'python', 'python3.13', 'python3.12', 'python3.11'].find(recent);
  if (!base) {
    console.error('Python 3.10 or newer is needed for the link downloader: https://www.python.org/downloads/');
    process.exit(1);
  }
  if (!run(base, ['-m', 'venv', '.venv'])) process.exit(1);
}
if (!run(python, ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', '--upgrade', 'yt-dlp[default]', 'deno'])) process.exit(1);
console.log('The link downloader is ready.');
