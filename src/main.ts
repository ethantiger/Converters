import './style.css';
import { convert } from './convert';
import { cleanDisk } from './disk';
import { CATALOG, KIND_NAMES, LINK_TARGETS, baseOf, detectKind, extOf, targetsFor, type Kind, type Target, type TargetGroup } from './formats';
import type { Options, Output, Quality } from './engines/types';
import { fetchLink, helperReady, parseLink } from './links';
import { zip } from './zip';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

type State = 'idle' | 'waiting' | 'working' | 'done' | 'failed';

type Tab = 'files' | 'pdf' | 'link';
const TABS: Tab[] = ['files', 'pdf', 'link'];

interface Item {
  tab: Tab;
  name: string;
  kind: Kind | 'link';
  size: number;
  files: File[];
  url?: string;
  maxHeight?: number;
  groups: TargetGroup[];
  target: Target;
  /** True once the person picked this file's format themselves. */
  chosen?: boolean;
  state: State;
  status: string;
  fraction: number | null;
  abort?: AbortController;
  output?: Output & { href: string; filename: string };
  el: HTMLLIElement;
}

const items: Item[] = [];
let running = false;

const rows = $('rows');
const linkUrl = $<HTMLInputElement>('link-url');
const linkTarget = $<HTMLSelectElement>('link-target');
const linkMessage = $('link-message');
const linkNote = linkMessage.textContent!;

const DEFAULTS: Record<Kind, string[]> = {
  image: ['jpg', 'png'], video: ['mp4', 'mov'], audio: ['mp3', 'wav'], document: ['pdf', 'png'], data: ['csv', 'xlsx'],
};

function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const unit = bytes < 1e6 ? 1 : bytes < 1e9 ? 2 : 3;
  const n = bytes / 1000 ** unit;
  return `${n.toFixed(n < 10 ? 1 : 0)} ${['', 'KB', 'MB', 'GB'][unit]}`;
}

function fillSelect(select: HTMLSelectElement, groups: TargetGroup[], selected: string) {
  select.replaceChildren(...groups.map((g) => {
    const group = document.createElement('optgroup');
    group.label = g.label;
    group.append(...g.targets.map((t) => new Option(t.label, t.id, false, t.id === selected)));
    return group;
  }));
}
const findTarget = (groups: TargetGroup[], id: string) => groups.flatMap((g) => g.targets).find((t) => t.id === id)!;

// ---- Tabs. Each has its own list; work carries on in the one that is not showing.

let tab: Tab = 'files';
const shown = () => items.filter((i) => i.tab === tab);

function showTab(next: Tab) {
  tab = next;
  for (const t of TABS) {
    const button = $(`tab-${t}`);
    button.setAttribute('aria-selected', String(t === tab));
    button.tabIndex = t === tab ? 0 : -1;
    $(`panel-${t}`).hidden = t !== tab;
  }
  $('catalog-section').hidden = tab !== 'files';
  history.replaceState(null, '', tab !== 'files' ? `#${tab}` : location.pathname + location.search);
  refresh();
}
for (const t of TABS) {
  $(`tab-${t}`).addEventListener('click', () => showTab(t));
  $(`tab-${t}`).addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const step = e.key === 'ArrowRight' ? 1 : -1;
    showTab(TABS[(TABS.indexOf(t) + step + TABS.length) % TABS.length]);
    $(`tab-${tab}`).focus();
  });
}

// ---- Rows

function createRow(item: Item): HTMLLIElement {
  const li = document.createElement('li');
  li.className = 'row';
  li.dataset.kind = item.kind;
  li.innerHTML = `
    <span class="tag"></span>
    <div><div class="name"></div><div class="status"></div></div>
    <div class="pick"><select></select></div>
    <div class="act"></div>
    <button type="button" class="remove"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    <div class="meter" hidden><i></i></div>`;
  const select = li.querySelector('select')!;
  fillSelect(select, item.groups, item.target.id);
  select.addEventListener('change', () => {
    const choice = findTarget(item.groups, select.value);
    item.chosen = true;
    item.target = choice;
    reset(item);
    // A choice also carries over to files of the same kind that nobody has set yet.
    for (const other of items) {
      if (other.tab !== item.tab || other.kind !== item.kind || other.chosen || other.state !== 'idle') continue;
      const target = findTarget(other.groups, choice.id);
      if (!target || target.ext === extOf(other.name)) continue;
      other.target = target;
      draw(other);
    }
    refresh();
  });
  li.querySelector('.remove')!.addEventListener('click', () => remove(item));
  return li;
}

function reset(item: Item) {
  if (item.output) URL.revokeObjectURL(item.output.href);
  item.output = undefined;
  item.state = 'idle';
  item.status = item.size ? formatSize(item.size) : 'From a link';
  draw(item);
}

function draw(item: Item) {
  const { el, state } = item;
  const busy = state === 'working' || state === 'waiting';
  el.classList.toggle('failed', state === 'failed');
  el.querySelector('.tag')!.textContent = item.kind === 'link' ? 'LINK' : extOf(item.name).toUpperCase() || KIND_NAMES[item.kind];
  const name = el.querySelector<HTMLElement>('.name')!;
  name.textContent = name.title = item.name;
  el.querySelector('.status')!.textContent = item.status;
  el.querySelector('.remove')!.setAttribute('aria-label', `Remove ${item.name}`);
  const select = el.querySelector('select')!;
  select.value = item.target.id;
  select.disabled = busy;
  select.setAttribute('aria-label', `Convert ${item.name} to`);

  const meter = el.querySelector<HTMLElement>('.meter')!;
  meter.hidden = state !== 'working';
  meter.classList.toggle('unknown', item.fraction === null);
  meter.style.setProperty('--done', String(item.fraction ?? 0));

  // Rebuild the action only when it changes, so progress updates never steal focus from it.
  const act = el.querySelector<HTMLElement>('.act')!;
  const wanted = busy ? 'cancel' : state === 'done' ? item.output!.href : '';
  if (act.dataset.shows === wanted) return;
  act.dataset.shows = wanted;
  act.replaceChildren();
  if (busy) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cancel';
    button.textContent = 'Cancel';
    button.addEventListener('click', () => cancel(item));
    act.append(button);
  } else if (state === 'done') {
    const link = document.createElement('a');
    link.className = 'save';
    link.href = item.output!.href;
    link.download = item.output!.filename;
    link.textContent = `Save ${item.output!.ext.toUpperCase()}`;
    act.append(link);
  }
}

function refresh() {
  const list = shown();
  for (const item of items) item.el.hidden = item.tab !== tab;
  $('queue').hidden = !list.length;
  const pending = list.filter((i) => i.state === 'idle' || i.state === 'failed').length;
  const button = $<HTMLButtonElement>('convert');
  button.disabled = !pending;
  button.textContent = pending > 1 ? `Convert ${pending} ${tab === 'link' ? 'links' : 'files'}` : 'Convert';
  $('save-all').hidden = list.filter((i) => i.state === 'done').length < 2;
  $('size-setting').hidden = !list.some((i) => i.kind === 'video');
  $('metadata-setting').hidden = !list.some((i) => i.kind === 'image');
}

function cancel(item: Item) {
  if (item.state === 'working') { item.abort?.abort(new DOMException('Canceled', 'AbortError')); return; }
  reset(item);
  refresh();
}

function remove(item: Item) {
  item.abort?.abort(new DOMException('Canceled', 'AbortError'));
  if (item.output) URL.revokeObjectURL(item.output.href);
  const at = items.indexOf(item);
  if (at >= 0) items.splice(at, 1);
  item.el.remove();
  refresh();
}

function add(init: Pick<Item, 'tab' | 'name' | 'kind' | 'size' | 'files' | 'groups' | 'target'> & Partial<Item>): Item {
  const item = { state: 'idle', status: '', fraction: null, ...init } as Item;
  item.el = createRow(item);
  items.push(item);
  rows.append(item.el);
  reset(item);
  return item;
}

const PDF_IMAGES = targetsFor('document', 'pdf').filter((g) => g.targets[0].kind === 'image');

function addFiles(files: Iterable<File>) {
  if (tab === 'link') showTab('files');
  const refused: string[] = [];
  for (const file of files) {
    const kind = detectKind(file);
    const ext = extOf(file.name);
    if (!kind || (tab === 'pdf' && ext !== 'pdf')) { refused.push(file.name); continue; }
    const groups = tab === 'pdf' ? PDF_IMAGES : targetsFor(kind, ext);
    const all = groups.flatMap((g) => g.targets);
    const same = ext === 'jpeg' ? 'jpg' : ext;
    const previous = shown().findLast((i) => i.kind === kind)?.target.id;
    const target = [previous, ...DEFAULTS[kind]].map((id) => all.find((t) => t.id === id && t.id !== same)).find(Boolean) ?? all[0];
    add({ tab, name: file.name, kind, size: file.size, files: [file], groups, target });
  }
  refresh();
  const hint = $(`panel-${tab}`).querySelector<HTMLElement>('.drop-hint')!;
  hint.dataset.usual ??= hint.textContent!;
  hint.classList.toggle('error', refused.length > 0);
  hint.textContent = refused.length
    ? `${tab === 'pdf' ? 'Not a PDF' : 'Not a supported type'}: ${refused.join(', ')}`
    : hint.dataset.usual;
}

// ---- Converting

function readOptions(item: Item): Options {
  return {
    quality: $<HTMLSelectElement>('quality').value as Quality,
    maxHeight: item.maxHeight ?? Number($<HTMLSelectElement>('max-height').value),
    stripMetadata: $<HTMLInputElement>('strip').checked,
  };
}

async function process(item: Item) {
  item.state = 'working';
  item.abort = new AbortController();
  const { signal } = item.abort;
  const options = readOptions(item);
  const progress = (fraction: number | null, stage: string) => {
    if (signal.aborted) return;
    item.fraction = fraction;
    item.status = fraction === null ? `${stage}…` : `${stage}, ${Math.floor(fraction * 100)}%`;
    draw(item);
  };
  try {
    const ctx = { options, signal, progress };
    if (item.url && !item.files.length) {
      item.files = await fetchLink(item.url, item.target.kind === 'audio', ctx, (title) => { item.name = title; draw(item); });
    }
    const output = await convert(item.files, item.kind === 'link' ? 'video' : item.kind, item.target, ctx);
    signal.throwIfAborted();
    const base = item.kind === 'link' ? item.name.replace(/[/\\:*?"<>|\n]+/g, ' ').trim().slice(0, 120) : baseOf(item.name);
    item.output = { ...output, href: URL.createObjectURL(output.blob), filename: `${base}.${output.ext}` };
    item.state = 'done';
    item.status = [item.size ? `${formatSize(item.size)} → ${formatSize(output.blob.size)}` : formatSize(output.blob.size), output.note].filter(Boolean).join(', ');
    $('announce').textContent = `${item.name} is ready`;
  } catch (err) {
    if (signal.aborted) { reset(item); return; }
    console.error(err);
    item.state = 'failed';
    item.status = err instanceof Error ? err.message : String(err);
    $('announce').textContent = `${item.name} failed: ${item.status}`;
  } finally {
    // A link's audio-only download has no picture, so a later format change must fetch again.
    if (item.url) item.files = [];
    item.abort = undefined;
  }
  draw(item);
}

/** One at a time: each engine already uses as much of the machine as it can. */
async function run() {
  if (running) return;
  running = true;
  try {
    for (let next; (next = items.find((i) => i.state === 'waiting')); ) {
      await process(next);
      refresh();
    }
  } finally {
    running = false;
  }
}

function enqueue(list: Item[]) {
  for (const item of list) {
    item.state = 'waiting';
    item.status = 'Waiting';
    draw(item);
  }
  refresh();
  void run();
}

// ---- Page events

for (const picker of document.querySelectorAll<HTMLInputElement>('.drop input')) {
  picker.addEventListener('change', () => { addFiles(picker.files ?? []); picker.value = ''; });
}
$('convert').addEventListener('click', () => enqueue(shown().filter((i) => i.state === 'idle' || i.state === 'failed')));
$('clear').addEventListener('click', () => { for (const item of shown()) remove(item); });
$('save-all').addEventListener('click', async () => {
  const button = $<HTMLButtonElement>('save-all');
  button.disabled = true;
  try {
    const blob = await zip(shown().filter((i) => i.output).map((i) => ({ name: i.output!.filename, blob: i.output!.blob })));
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'converted.zip';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  } finally {
    button.disabled = false;
  }
});

let depth = 0;
const carriesFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files');
addEventListener('dragenter', (e) => { if (carriesFiles(e)) { depth++; document.body.classList.add('dragging'); } });
addEventListener('dragleave', (e) => { if (carriesFiles(e) && --depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } });
addEventListener('dragover', (e) => { if (carriesFiles(e)) e.preventDefault(); });
addEventListener('drop', (e) => {
  if (!carriesFiles(e)) return;
  e.preventDefault();
  depth = 0;
  document.body.classList.remove('dragging');
  addFiles(e.dataTransfer!.files);
});
addEventListener('paste', (e) => {
  if (e.clipboardData?.files.length) { e.preventDefault(); addFiles(e.clipboardData.files); }
});
addEventListener('beforeunload', (e) => { if (running) e.preventDefault(); });

// ---- Links

fillSelect(linkTarget, LINK_TARGETS, 'mp4');
const linkSize = $<HTMLSelectElement>('link-size');
linkTarget.addEventListener('change', () => {
  const audio = findTarget(LINK_TARGETS, linkTarget.value).kind === 'audio';
  linkSize.disabled = audio;
  $('link-form').querySelector('button')!.textContent = audio ? 'Get audio' : 'Get video';
});

function showLinkMessage(text: string, error = false) {
  linkMessage.textContent = text;
  linkMessage.classList.toggle('error', error);
  linkUrl.setAttribute('aria-invalid', String(error));
}

$('link-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = parseLink(linkUrl.value);
  if (!url) { showLinkMessage('Paste a YouTube, Instagram or TikTok link.', true); linkUrl.focus(); return; }
  if (!(await helperReady())) {
    showLinkMessage('Links need the small helper that runs on your computer. In the project folder run "npm run setup" once, then "npm start". Everything else on this page works without it.', true);
    return;
  }
  showLinkMessage(linkNote);
  const target = findTarget(LINK_TARGETS, linkTarget.value);
  const item = add({ tab: 'link', name: url.replace(/^https?:\/\/(www\.)?/, ''), kind: 'link', size: 0, files: [], url, maxHeight: Number(linkSize.value), groups: LINK_TARGETS, target });
  linkUrl.value = '';
  enqueue([item]);
});

// ---- Reference table

$('catalog').innerHTML = `<thead><tr><th scope="col">Type</th><th scope="col">Opens</th><th scope="col">Saves as</th></tr></thead><tbody>${CATALOG.map((c) => `
  <tr><th scope="row" data-kind="${c.kind}">${KIND_NAMES[c.kind]}</th><td>${c.inputs.map((i) => i.toUpperCase()).join(', ')}</td><td>${
  [...c.outputs.map((o) => o.label), ...({ video: ['any audio format'], image: ['PDF'], document: ['page images (from PDF)'], data: ['PDF', 'Word', 'HTML', 'Markdown'], audio: [] }[c.kind])].join(', ')
}</td></tr>`).join('')}</tbody>`;

const linked = TABS.find((t) => location.hash === `#${t}`);
if (linked) showTab(linked);
void cleanDisk();
