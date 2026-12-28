export type Kind = 'image' | 'video' | 'audio' | 'document' | 'data';

export interface Target {
  id: string;
  ext: string;
  label: string;
  mime: string;
  kind: Kind;
}

const t = (kind: Kind, id: string, label: string, mime: string, ext = id): Target => ({ id, ext, label, mime, kind });

const IMAGE = [
  t('image', 'jpg', 'JPG', 'image/jpeg'),
  t('image', 'png', 'PNG', 'image/png'),
  t('image', 'webp', 'WebP', 'image/webp'),
  t('image', 'heic', 'HEIC', 'image/heic'),
  t('image', 'avif', 'AVIF', 'image/avif'),
  t('image', 'gif', 'GIF', 'image/gif'),
  t('image', 'tiff', 'TIFF', 'image/tiff'),
  t('image', 'bmp', 'BMP', 'image/bmp'),
  t('image', 'ico', 'ICO', 'image/x-icon'),
  t('image', 'jxl', 'JPEG XL', 'image/jxl'),
  t('image', 'jp2', 'JPEG 2000', 'image/jp2'),
  t('image', 'psd', 'PSD', 'image/vnd.adobe.photoshop'),
  t('image', 'tga', 'TGA', 'image/x-tga'),
  t('image', 'qoi', 'QOI', 'image/qoi'),
  t('image', 'ppm', 'PPM', 'image/x-portable-pixmap'),
];

const VIDEO = [
  t('video', 'mp4', 'MP4 (H.264)', 'video/mp4'),
  t('video', 'mp4-hevc', 'MP4 (HEVC / H.265)', 'video/mp4', 'mp4'),
  t('video', 'mov', 'MOV (H.264)', 'video/quicktime'),
  t('video', 'mov-hevc', 'MOV (HEVC / H.265)', 'video/quicktime', 'mov'),
  t('video', 'webm', 'WebM (VP9)', 'video/webm'),
  t('video', 'mkv', 'MKV', 'video/x-matroska'),
  t('video', 'avi', 'AVI', 'video/x-msvideo'),
  t('video', 'mpg', 'MPEG-2', 'video/mpeg'),
  t('video', 'ts', 'MPEG-TS', 'video/mp2t'),
  t('video', 'wmv', 'WMV', 'video/x-ms-wmv'),
  t('video', 'flv', 'FLV', 'video/x-flv'),
  t('image', 'gif', 'Animated GIF', 'image/gif'),
];

const AUDIO = [
  t('audio', 'mp3', 'MP3', 'audio/mpeg'),
  t('audio', 'm4a', 'M4A (AAC)', 'audio/mp4'),
  t('audio', 'aac', 'AAC', 'audio/aac'),
  t('audio', 'wav', 'WAV', 'audio/wav'),
  t('audio', 'flac', 'FLAC', 'audio/flac'),
  t('audio', 'ogg', 'OGG (Vorbis)', 'audio/ogg'),
  t('audio', 'opus', 'Opus', 'audio/ogg'),
  t('audio', 'aiff', 'AIFF', 'audio/aiff'),
  t('audio', 'wma', 'WMA', 'audio/x-ms-wma'),
];

const PDF = t('document', 'pdf', 'PDF', 'application/pdf');
const DOCX = t('document', 'docx', 'Word (DOCX)', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
const HTML = t('document', 'html', 'HTML', 'text/html');
const MD = t('document', 'md', 'Markdown', 'text/markdown');
const DOCUMENT = [
  PDF, DOCX,
  t('document', 'odt', 'ODT', 'application/vnd.oasis.opendocument.text'),
  t('document', 'rtf', 'RTF', 'application/rtf'),
  t('document', 'epub', 'EPUB', 'application/epub+zip'),
  HTML, MD,
  t('document', 'txt', 'Plain text', 'text/plain'),
  t('document', 'tex', 'LaTeX', 'application/x-tex'),
  t('document', 'rst', 'reStructuredText', 'text/x-rst'),
  t('document', 'org', 'Org', 'text/org'),
  t('document', 'typ', 'Typst', 'text/plain'),
  t('document', 'pptx', 'PowerPoint (PPTX)', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'),
];

const DATA = [
  t('data', 'xlsx', 'Excel (XLSX)', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
  t('data', 'xls', 'Excel 97 (XLS)', 'application/vnd.ms-excel'),
  t('data', 'ods', 'ODS', 'application/vnd.oasis.opendocument.spreadsheet'),
  t('data', 'csv', 'CSV', 'text/csv'),
  t('data', 'tsv', 'TSV', 'text/tab-separated-values'),
  t('data', 'json', 'JSON', 'application/json'),
  t('data', 'yaml', 'YAML', 'application/yaml'),
  t('data', 'xml', 'XML', 'application/xml'),
];

const INPUTS: Record<Kind, string[]> = {
  image: 'jpg jpeg jfif png webp heic heif avif gif tif tiff bmp ico jxl jp2 psd tga qoi ppm pgm pbm exr hdr dds pcx svg xcf dng cr2 cr3 nef arw raf orf rw2'.split(' '),
  video: 'mp4 m4v mov mkv webm avi wmv flv mpg mpeg ts m2ts mts 3gp 3g2 ogv vob asf hevc h265 h264 264 265 mxf'.split(' '),
  audio: 'mp3 m4a m4b aac wav flac ogg oga opus aiff aif wma amr ac3 mka caf'.split(' '),
  document: 'pdf docx odt rtf epub html htm md markdown txt text tex rst org typ ipynb'.split(' '),
  data: 'xlsx xlsm xls ods csv tsv json yaml yml xml'.split(' '),
};

export const KIND_NAMES: Record<Kind, string> = {
  image: 'Images', video: 'Video', audio: 'Audio', document: 'Documents', data: 'Data',
};
export const CATALOG = (Object.keys(INPUTS) as Kind[]).map((kind) => ({
  kind,
  inputs: INPUTS[kind],
  outputs: { image: IMAGE, video: VIDEO, audio: AUDIO, document: DOCUMENT, data: DATA }[kind],
}));

export const extOf = (name: string) => /\.([^./\\]+)$/.exec(name)?.[1].toLowerCase() ?? '';
export const baseOf = (name: string) => name.replace(/\.[^./\\]+$/, '') || 'file';

export function detectKind(file: File): Kind | null {
  const ext = extOf(file.name);
  for (const { kind, inputs } of CATALOG) if (inputs.includes(ext)) return kind;
  const major = file.type.split('/')[0];
  return major === 'image' || major === 'video' || major === 'audio' ? major : null;
}

export interface TargetGroup { label: string; targets: Target[] }

/** Every format a file can become. Media with no picture never offers video, and so on. */
export function targetsFor(kind: Kind, ext: string): TargetGroup[] {
  const images = (ids: string[]) => IMAGE.filter((f) => ids.includes(f.id));
  switch (kind) {
    case 'image': {
      const groups = [{ label: 'Image', targets: IMAGE }, { label: 'Document', targets: [PDF] }];
      if (ext === 'gif') groups.push({ label: 'Video', targets: VIDEO.filter((v) => ['mp4', 'mov', 'webm', 'mkv'].includes(v.id)) });
      return groups;
    }
    case 'video':
      return [{ label: 'Video', targets: VIDEO }, { label: 'Audio only', targets: AUDIO }];
    case 'audio':
      return [{ label: 'Audio', targets: AUDIO }];
    case 'document':
      return ext === 'pdf'
        ? [{ label: 'One image per page', targets: images(['png', 'jpg', 'webp']) },
           { label: 'Text only, layout is lost', targets: DOCUMENT.filter((d) => ['docx', 'odt', 'rtf', 'epub', 'html', 'md', 'txt'].includes(d.id)) }]
        : [{ label: 'Document', targets: DOCUMENT }];
    case 'data':
      return [{ label: 'Data', targets: DATA }, { label: 'Table in a document', targets: [PDF, DOCX, HTML, MD] }];
  }
}

export const LINK_TARGETS: TargetGroup[] = [
  { label: 'Video', targets: VIDEO },
  { label: 'Audio only', targets: AUDIO },
];
