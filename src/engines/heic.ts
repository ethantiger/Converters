/**
 * No usable in-browser library writes HEIC, but a HEIC file is just HEVC key frames in a
 * small ISO-BMFF wrapper. The browser's own encoder makes the frames; this writes the
 * wrapper. Pictures beyond the encoder's size limit are split into tiles, as phones do.
 */
const MAX_SINGLE = 4096;
const TILE = 2048;
const CODEC = 'hvc1.1.6.L183.B0';
// Matches the 'nclx' box below: sRGB colors, BT.709 matrix, limited range.
const COLOR = { primaries: 'bt709', transfer: 'iec61966-2-1', matrix: 'bt709', fullRange: false } as const;

interface Pixels { data: Uint8Array; width: number; height: number }
interface Frame { hvcC: Uint8Array; data: Uint8Array }

export async function encodeHeic(image: Pixels, icc: Uint8Array | null, quantizer: number, signal: AbortSignal): Promise<Blob> {
  const { width, height } = image;
  const single = width <= MAX_SINGLE && height <= MAX_SINGLE;
  // 4:2:0 needs even sizes and hardware encoders have a minimum. The padding is cropped on display.
  const codedW = single ? Math.max(128, width + (width & 1)) : TILE;
  const codedH = single ? Math.max(128, height + (height & 1)) : TILE;
  const columns = single ? 1 : Math.ceil(width / TILE);
  const rows = single ? 1 : Math.ceil(height / TILE);

  const config: VideoEncoderConfig = {
    codec: CODEC, width: codedW, height: codedH, framerate: 1, bitrateMode: 'quantizer', latencyMode: 'quality',
  };
  const supported = typeof VideoEncoder !== 'undefined' && (await VideoEncoder.isConfigSupported(config)).supported;
  if (!supported) throw new Error('This browser has no HEVC encoder, which HEIC needs. Use Chrome, Edge or Safari on a recent computer.');

  const frames: Frame[] = [];
  let failure: Error | null = null;
  let hvcC: Uint8Array | null = null;
  const encoder = new VideoEncoder({
    output(chunk, metadata) {
      const description = metadata?.decoderConfig?.description;
      if (description) hvcC = toBytes(description);
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      if (hvcC) frames.push({ hvcC, data });
    },
    error(err) { failure = err; },
  });
  try {
    encoder.configure(config);
    for (let i = 0; i < rows * columns; i++) {
      signal.throwIfAborted();
      const planes = toI420(image, (i % columns) * codedW, Math.floor(i / columns) * codedH, codedW, codedH);
      const frame = new VideoFrame(planes, { format: 'I420', codedWidth: codedW, codedHeight: codedH, timestamp: i * 1e6, colorSpace: COLOR });
      encoder.encode(frame, { keyFrame: true, hevc: { quantizer } } as VideoEncoderEncodeOptions);
      frame.close();
      await encoder.flush();
    }
  } catch (err) {
    throw failure ?? err;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  if (frames.length !== rows * columns) throw new Error('The HEVC encoder returned no picture');
  return new Blob([wrap(frames, { width, height, codedW, codedH, columns, rows, icc })], { type: 'image/heic' });
}

const toBytes = (b: AllowSharedBufferSource) => (ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : new Uint8Array(b)).slice();

/** Cuts one tile out as BT.709 4:2:0, repeating the last row and column into any padding. */
function toI420({ data, width, height }: Pixels, x0: number, y0: number, w: number, h: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(w * h * 1.5);
  const uAt = w * h;
  const vAt = uAt + (w * h) / 4;
  const xs = Uint32Array.from({ length: w }, (_, x) => Math.min(x0 + x, width - 1) * 4);
  for (let y = 0; y < h; y += 2) {
    const top = Math.min(y0 + y, height - 1) * width * 4;
    const bottom = Math.min(y0 + y + 1, height - 1) * width * 4;
    for (let x = 0; x < w; x += 2) {
      let r = 0, g = 0, b = 0;
      for (let k = 0; k < 4; k++) {
        const p = (k & 2 ? bottom : top) + xs[x + (k & 1)];
        const pr = data[p], pg = data[p + 1], pb = data[p + 2];
        r += pr; g += pg; b += pb;
        out[(y + (k >> 1)) * w + x + (k & 1)] = 16.5 + 0.18259 * pr + 0.61423 * pg + 0.06201 * pb;
      }
      const c = (y / 2) * (w / 2) + x / 2;
      out[uAt + c] = 128.5 + (-0.10064 * r - 0.33857 * g + 0.43922 * b) / 4;
      out[vAt + c] = 128.5 + (0.43922 * r - 0.39894 * g - 0.04027 * b) / 4;
    }
  }
  return out;
}

// ---- Container

const u8 = (...n: number[]) => Uint8Array.from(n);
const u16 = (n: number) => u8(n >> 8, n & 255);
const u32 = (n: number) => u8(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
const str = (s: string) => new TextEncoder().encode(s);

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
const box = (type: string, ...body: Uint8Array[]) => {
  const content = concat(...body);
  return concat(u32(content.length + 8), str(type), content);
};
const fullBox = (type: string, version: number, flags: number, ...body: Uint8Array[]) =>
  box(type, u8(version, flags >> 16, (flags >> 8) & 255, flags & 255), ...body);

interface Layout {
  width: number; height: number; codedW: number; codedH: number; columns: number; rows: number; icc: Uint8Array | null;
}

function wrap(frames: Frame[], { width, height, codedW, codedH, columns, rows, icc }: Layout) {
  const tiled = frames.length > 1;
  const padded = !tiled && (codedW !== width || codedH !== height);

  // Item 1 is the picture shown. When tiled it is a recipe that points at items 2 and up.
  const items = frames.map((f, i) => ({ id: i + (tiled ? 2 : 1), type: 'hvc1', hidden: tiled, data: f.data }));
  if (tiled) {
    const grid = concat(u8(0, 1, rows - 1, columns - 1), u32(width), u32(height));
    items.unshift({ id: 1, type: 'grid', hidden: false, data: grid });
  }

  const properties: Uint8Array[] = [];
  const property = (data: Uint8Array, essential = false) => (essential ? 0x80 : 0) | properties.push(data);
  const color = [
    property(box('colr', str('nclx'), u16(1), u16(13), u16(1), u8(0))),
    ...(icc ? [property(box('colr', str('prof'), icc))] : []),
    property(fullBox('pixi', 0, 0, u8(3, 8, 8, 8))),
  ];
  const coded = [property(box('hvcC', frames[0].hvcC), true), property(fullBox('ispe', 0, 0, u32(codedW), u32(codedH)))];
  const main = tiled
    ? [property(fullBox('ispe', 0, 0, u32(width), u32(height))), ...color]
    : [...coded, ...color, ...(padded
        ? [property(box('clap', u32(width), u32(1), u32(height), u32(1), u32(width - codedW), u32(2), u32(height - codedH), u32(2)), true)]
        : [])];
  const uses = items.map((item) => (item.id === 1 ? main : [...coded, ...color]));

  const ftyp = box('ftyp', str('heic'), u32(0), str('mif1'), str('heic'));
  const meta = (start: number) => {
    let offset = start;
    const locations = items.map((item) => {
      const entry = concat(u16(item.id), u16(0), u16(1), u32(offset), u32(item.data.length));
      offset += item.data.length;
      return entry;
    });
    return fullBox('meta', 0, 0,
      fullBox('hdlr', 0, 0, u32(0), str('pict'), new Uint8Array(12), u8(0)),
      fullBox('pitm', 0, 0, u16(1)),
      fullBox('iloc', 0, 0, u8(0x44, 0), u16(items.length), ...locations),
      fullBox('iinf', 0, 0, u16(items.length), ...items.map((i) => fullBox('infe', 2, i.hidden ? 1 : 0, u16(i.id), u16(0), str(i.type), u8(0)))),
      ...(tiled ? [fullBox('iref', 0, 0, box('dimg', u16(1), u16(frames.length), ...frames.map((_, i) => u16(i + 2))))] : []),
      box('iprp', box('ipco', ...properties),
        fullBox('ipma', 0, 0, u32(items.length), ...items.map((item, i) => concat(u16(item.id), u8(uses[i].length, ...uses[i]))))),
    );
  };
  return concat(ftyp, meta(ftyp.length + meta(0).length + 8), box('mdat', ...items.map((i) => i.data)));
}
