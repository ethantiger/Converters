import { createPandocInstance, type PandocInstance } from 'pandoc-wasm/core';
import pandocWasm from 'pandoc-wasm/pandoc.wasm?url';
import { createTypstCompiler, type TypstCompiler } from '@myriaddreamin/typst.ts/compiler';
import { disableDefaultFontAssets, loadFonts } from '@myriaddreamin/typst.ts/options.init';
import typstWasm from '@myriaddreamin/typst-ts-web-compiler/wasm?url';
import serif from '@expo-google-fonts/source-serif-4/400Regular/SourceSerif4_400Regular.ttf?url';
import serifItalic from '@expo-google-fonts/source-serif-4/400Regular_Italic/SourceSerif4_400Regular_Italic.ttf?url';
import serifBold from '@expo-google-fonts/source-serif-4/700Bold/SourceSerif4_700Bold.ttf?url';
import serifBoldItalic from '@expo-google-fonts/source-serif-4/700Bold_Italic/SourceSerif4_700Bold_Italic.ttf?url';
import sans from 'dejavu-fonts-ttf/ttf/DejaVuSans.ttf?url';
import mono from 'dejavu-fonts-ttf/ttf/DejaVuSansMono.ttf?url';
import math from 'dejavu-fonts-ttf/ttf/DejaVuMathTeXGyre.ttf?url';
import { serve } from './worker-client';

export interface PandocRequest { from: string; to: string; ext: string; title: string; input: Blob }

let pandoc: Promise<PandocInstance> | undefined;
let typst: Promise<TypstCompiler> | undefined;

serve<PandocRequest, Blob>(async ({ from, to, ext, title, input }) => {
  const { convert } = await (pandoc ??= fetch(pandocWasm).then((r) => r.arrayBuffer()).then(createPandocInstance));
  const pdf = to === 'pdf';
  const outputName = `result.${pdf ? 'typ' : ext}`;
  const { files, mediaFiles, stderr } = await convert({
    from, to: pdf ? 'typst' : to,
    'input-files': ['source'],
    'output-file': outputName,
    standalone: true,
    'embed-resources': to === 'html',
    ...(pdf ? { 'extract-media': 'media', variables: { mainfont: 'Source Serif 4', codefont: 'DejaVu Sans Mono', mathfont: 'DejaVu Math TeX Gyre' } } : {}),
    // HTML and EPUB require a title; pandoc would otherwise warn and invent one.
    ...(to === 'html' || to === 'epub' ? { metadata: { pagetitle: title, ...(to === 'epub' ? { title } : {}) } } : {}),
  }, null, { source: input });

  const output = files[outputName];
  if (output === undefined) throw new Error(stderr.trim().split('\n').pop() || 'The document could not be converted');
  if (!pdf) return { result: new Blob([output]) };

  const media = new Map<string, Uint8Array>();
  for (const [name, blob] of Object.entries(mediaFiles)) media.set(name, new Uint8Array(await blob.arrayBuffer()));
  const bytes = await typeset(await new Blob([output]).text(), media);
  return { result: new Blob([bytes as Uint8Array<ArrayBuffer>]) };
});

const BLANK_PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));

async function typeset(source: string, media: Map<string, Uint8Array>): Promise<Uint8Array> {
  const compiler = await (typst ??= (async () => {
    const c = createTypstCompiler();
    await c.init({
      getModule: () => typstWasm,
      beforeBuild: [disableDefaultFontAssets(), loadFonts([serif, serifItalic, serifBold, serifBoldItalic, sans, mono, math].map((u) => new URL(u, self.location.href).href))],
    });
    return c;
  })());

  compiler.resetShadow();
  // An image that could not be loaded (a web address, a missing file) must not stop the whole document.
  const text = source.replace(/image\("((?:[^"\\]|\\.)*)"/g, (whole, raw: string) => {
    const path = raw.replace(/\\(.)/g, '$1').replace(/^\.?\//, '');
    return media.has(path) ? whole : 'image("/blank.png"';
  });
  compiler.mapShadow('/blank.png', BLANK_PNG);
  for (const [name, bytes] of media) compiler.mapShadow(`/${name.replace(/^\.?\//, '')}`, bytes);
  compiler.addSource('/main.typ', text);
  const { result, diagnostics } = await compiler.compile({ mainFilePath: '/main.typ', format: 1, diagnostics: 'unix' });
  if (!result) throw new Error(`Could not lay out the PDF: ${diagnostics?.[0] ?? 'unknown error'}`);
  return result;
}
