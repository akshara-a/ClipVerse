# ClipVerse – Universal Copy & Capture

**If you can see it, you can copy it.**

ClipVerse is a local-first universal clipboard, content extraction, conversion, and capture management extension for Visual Studio Code. It prioritizes official VS Code APIs and original workspace assets before falling back to OS accessibility, screen capture, and local OCR.

## Keyboard Shortcuts

- **`Ctrl + Shift + Alt + S`** (`Cmd + Shift + Alt + S` on macOS): **Capture Region** — Select any region on screen to extract text or tables via local OCR into the editable preview (falls back to image if no text is detected).
- **`Ctrl + Shift + Alt + T`** (`Cmd + Shift + Alt + T` on macOS): **Extract Text** — Capture a screen region and copy OCR-extracted plain text directly to the clipboard.
- **`Ctrl + Shift + Alt + C`** (`Cmd + Shift + Alt + C` on macOS): **Smart Copy** — Extract from the active editor, notebook, terminal, or workspace image/SVG asset first.
- **`Ctrl + Shift + Alt + H`** (`Cmd + Shift + Alt + H` on macOS): **Open Clipboard History** — Open the ClipVerse sidebar.

## Features

- **Pluggable Extraction Pipeline**: Supports source code editors, Markdown, notebooks, integrated terminals, diagnostics, workspace images/SVGs, Windows UI Automation accessibility, screen capture, scroll stitching, and local `tesseract.js` OCR.
- **Table & Image Engines**: Extracts Markdown, CSV/TSV, and OCR-detected tables; crops, converts, and stitches images using `sharp`.
- **Rich Clipboard & 14 Export Formats**: Copies `text/plain`, `text/html`, `text/rtf`, and `image/png`; exports to `TXT`, `Markdown`, `HTML`, `JSON`, `CSV`, `TSV`, `XLSX`, `PNG`, `JPEG`, `WebP`, `SVG`, `PDF`, `DOCX`, and `ZIP`.
- **Local-First Privacy**: Zero cloud uploads or telemetry. Scans captures for potential secrets and excludes sensitive captures from history by default.

## Development

```powershell
pnpm.cmd install
pnpm.cmd run compile
pnpm.cmd run lint
pnpm.cmd test
pnpm.cmd run package
```

## License

[MIT](LICENSE)
