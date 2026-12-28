import * as XLSX from 'xlsx';
import { dump, load } from 'js-yaml';
import { XMLBuilder, XMLParser } from 'fast-xml-parser';
import { baseOf, extOf, type Target } from '../formats';
import { zip } from '../zip';
import { write as writeDocument } from './document';
import type { Context, Output } from './types';

const TABLES = new Set(['xlsx', 'xlsm', 'xls', 'ods', 'csv', 'tsv']);
const TREES = new Set(['json', 'yaml', 'xml']);

export async function convertData(file: File, target: Target, ctx: Context): Promise<Output> {
  ctx.progress(null, 'Converting');
  const ext = extOf(file.name);
  const out = (parts: BlobPart, note?: string): Output => ({ ext: target.ext, blob: new Blob([parts], { type: target.mime }), note });

  if (TREES.has(target.id)) {
    const value = TABLES.has(ext) ? bookToValue(await readBook(file, ext)) : parseTree(await file.text(), ext);
    return out(formatTree(value, target.id));
  }

  const book = TABLES.has(ext) ? await readBook(file, ext) : valueToBook(parseTree(await file.text(), ext));
  if (target.kind === 'document') {
    const name = book.SheetNames[0];
    const csv = XLSX.utils.sheet_to_csv(book.Sheets[name]);
    const result = await writeDocument(new Blob([csv]), 'csv', baseOf(file.name), target, ctx);
    return { ...result, note: book.SheetNames.length > 1 ? `First sheet only: ${name}` : undefined };
  }
  if (target.id === 'csv' || target.id === 'tsv') {
    const FS = target.id === 'csv' ? ',' : '\t';
    const sheets = book.SheetNames.map((name) => ({ name, text: XLSX.utils.sheet_to_csv(book.Sheets[name], { FS }) }));
    if (sheets.length === 1) return out(sheets[0].text);
    const blob = await zip(sheets.map((s) => ({ name: `${s.name}.${target.ext}`, blob: new Blob([s.text]) })));
    return { ext: 'zip', blob, note: `${sheets.length} sheets` };
  }
  return out(XLSX.write(book, { type: 'array', bookType: target.id === 'xls' ? 'biff8' : (target.id as 'xlsx' | 'ods'), compression: true }));
}

async function readBook(file: File, ext: string): Promise<XLSX.WorkBook> {
  // Text is decoded here as UTF-8. 'raw' keeps cells as typed, so 007 does not become 7.
  if (ext === 'csv' || ext === 'tsv') return XLSX.read(await file.text(), { type: 'string', raw: true, FS: ext === 'tsv' ? '\t' : undefined });
  return XLSX.read(await file.arrayBuffer(), { cellDates: true });
}

function bookToValue(book: XLSX.WorkBook): unknown {
  const rows = (name: string) => XLSX.utils.sheet_to_json(book.Sheets[name], { defval: null });
  return book.SheetNames.length === 1 ? rows(book.SheetNames[0]) : Object.fromEntries(book.SheetNames.map((n) => [n, rows(n)]));
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const cell = (v: unknown) => (typeof v === 'object' && v !== null && !(v instanceof Date) ? JSON.stringify(v) : v);

function valueToBook(value: unknown): XLSX.WorkBook {
  const book = XLSX.utils.book_new();
  const add = (rows: unknown[], name: string) => {
    const sheet = rows.every(Array.isArray)
      ? XLSX.utils.aoa_to_sheet((rows as unknown[][]).map((r) => r.map(cell)))
      : XLSX.utils.json_to_sheet(rows.map((r) => (isRecord(r) ? Object.fromEntries(Object.entries(r).map(([k, v]) => [k, cell(v)])) : { value: cell(r) })));
    XLSX.utils.book_append_sheet(book, sheet, name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet', true);
  };
  // XML and wrapped JSON often bury the rows: { catalog: { book: [...] } }.
  let v = value;
  while (isRecord(v) && Object.keys(v).length === 1 && typeof Object.values(v)[0] === 'object' && Object.values(v)[0] !== null) v = Object.values(v)[0];
  if (Array.isArray(v)) add(v, 'Sheet1');
  else if (isRecord(v) && Object.values(v).length && Object.values(v).every(Array.isArray)) for (const [name, rows] of Object.entries(v)) add(rows as unknown[], name);
  else add([v], 'Sheet1');
  return book;
}

function parseTree(text: string, ext: string): unknown {
  try {
    if (ext === 'json') return JSON.parse(text);
    if (ext === 'yaml' || ext === 'yml') return load(text);
    return new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', ignoreDeclaration: true, ignorePiTags: true }).parse(text, true);
  } catch (err) {
    throw new Error(`This is not valid ${ext.toUpperCase()}: ${(err as Error).message.split('\n')[0]}`);
  }
}

function formatTree(value: unknown, id: string): string {
  if (id === 'json') return `${JSON.stringify(value, null, 2)}\n`;
  if (id === 'yaml') return dump(value, { lineWidth: 120 });
  const single = isRecord(value) && Object.keys(value).length === 1 && !Array.isArray(Object.values(value)[0]);
  const root = single ? value : { root: Array.isArray(value) ? { item: value } : value };
  const body = new XMLBuilder({ ignoreAttributes: false, attributeNamePrefix: '@', format: true }).build(xmlSafe(root));
  return `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
}

/** Column titles such as "Unit price" are not legal XML names. */
function xmlSafe(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(xmlSafe);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => {
    if (k === '#text') return [k, v];
    const name = k.replace(/[^\p{L}\p{N}_.@:-]/gu, '_');
    return [/^@?[\p{L}_]/u.test(name) ? name : `_${name}`, xmlSafe(v)];
  }));
}
