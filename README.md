# Converters

Converts images, video, audio, documents and data in the browser. Files never leave your computer.

## Run it

```bash
npm install
npm run setup   # once, for YouTube / Instagram / TikTok links (needs Python 3.10+)
npm start       # builds, then serves http://localhost:4173
```

`npm run dev` runs it with live reload on port 5183. Run `npm run setup` again whenever links stop working: the
sites change often, and it installs the newest yt-dlp.

## What runs where

| Job | Done by | Where |
|---|---|---|
| Images | ImageMagick (wasm); HEIC writing uses the browser's HEVC encoder | Browser |
| Video, audio | Mediabunny with hardware codecs, then ffmpeg.wasm for anything it cannot handle | Browser |
| Documents | Pandoc and Typst (wasm), pdf.js for reading PDFs | Browser |
| Spreadsheets, JSON, YAML, XML | SheetJS and small parsers | Browser |
| Fetching a link | yt-dlp, through `server/api.mjs` | This computer, not the browser |

The link helper exists because those sites refuse requests from other web pages. It only listens on 127.0.0.1, only
accepts requests from this app and only those three sites. It passes the original tracks to the page, which merges and
converts them. The temporary copy is then deleted.

Without the helper, `dist/` is a plain static site and can go on any static host. Everything but links works there.

## Limits

- Formats convert within their own family, plus the sensible crossings: video to audio or GIF, images to PDF, PDF to
  images or text, tables to documents.
- HEIC and HEVC output need a browser with an HEVC encoder: Chrome, Edge or Safari on most recent computers, not Firefox.
  HEIC output has no transparency.
- AVI, WMV, FLV, MPEG and GIF go through ffmpeg.wasm, which is slower and limited to about 2 GB of memory.
- If a video already holds the right codec, it is copied without quality loss. "Smaller file" always re-encodes.
- PDF to Word, Markdown and so on keeps the text, not the layout. Scanned PDFs have no text to extract.
- PDFs made from documents have fonts for Latin, Greek and Cyrillic, not Chinese, Japanese or Korean.

## Private or blocked links

Some posts are only shown to signed-in people. You can let yt-dlp use the sign-in from your own browser:

```bash
COOKIES_FROM_BROWSER=chrome npm run serve
```

Only save videos you own or have permission to use, and check the site's terms.

## Licenses

ffmpeg.wasm and Pandoc are GPL. That does not affect personal use, but it matters if you distribute the app.
