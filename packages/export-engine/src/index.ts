import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { CaptureBlock, CaptureDocument, TableBlock } from '@clipverse/content-model';
import { convertImageFormat } from '@clipverse/image-engine';
import { ExportFormat } from '@clipverse/shared';
import {
  tableToDelimited,
  tableToHtml,
  tableToJson,
  tableToMarkdown,
} from '@clipverse/table-engine';

export interface ExportAsset {
  relativePath: string;
  buffer: Buffer;
}

export interface ExportOutput {
  format: ExportFormat;
  mimeType: string;
  data: Buffer;
  textPreview?: string;
  assets?: ExportAsset[];
}

export async function exportDocument(
  doc: CaptureDocument,
  format: ExportFormat,
): Promise<ExportOutput> {
  switch (format) {
    case 'txt': {
      const txt = renderPlainText(doc);
      return { format, mimeType: 'text/plain', data: Buffer.from(txt, 'utf8'), textPreview: txt };
    }
    case 'markdown': {
      const { markdown, assets } = renderMarkdown(doc);
      return {
        format,
        mimeType: 'text/markdown',
        data: Buffer.from(markdown, 'utf8'),
        textPreview: markdown,
        assets,
      };
    }
    case 'html': {
      const html = renderHtml(doc);
      return { format, mimeType: 'text/html', data: Buffer.from(html, 'utf8'), textPreview: html };
    }
    case 'json': {
      const json = JSON.stringify(doc, null, 2);
      return {
        format,
        mimeType: 'application/json',
        data: Buffer.from(json, 'utf8'),
        textPreview: json,
      };
    }
    case 'csv': {
      const csv = renderTablesDelimited(doc, ',');
      return { format, mimeType: 'text/csv', data: Buffer.from(csv, 'utf8'), textPreview: csv };
    }
    case 'tsv': {
      const tsv = renderTablesDelimited(doc, '\t');
      return {
        format,
        mimeType: 'text/tab-separated-values',
        data: Buffer.from(tsv, 'utf8'),
        textPreview: tsv,
      };
    }
    case 'xlsx': {
      const buf = await renderXlsx(doc);
      return {
        format,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        data: buf,
      };
    }
    case 'png':
    case 'jpeg':
    case 'webp': {
      const imgBuf = await extractFirstImageBuffer(doc, format);
      return { format, mimeType: `image/${format}`, data: imgBuf };
    }
    case 'svg': {
      const svg = extractFirstSvg(doc);
      return {
        format,
        mimeType: 'image/svg+xml',
        data: Buffer.from(svg, 'utf8'),
        textPreview: svg,
      };
    }
    case 'pdf': {
      const pdf = renderPdf(doc);
      return { format, mimeType: 'application/pdf', data: pdf };
    }
    case 'docx': {
      const docx = await renderDocx(doc);
      return {
        format,
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        data: docx,
      };
    }
    case 'zip': {
      const zip = await renderZipBundle(doc);
      return { format, mimeType: 'application/zip', data: zip };
    }
    default:
      throw new Error(`Unsupported export format: ${String(format)}`);
  }
}

export async function writeExportToFile(output: ExportOutput, targetFilePath: string): Promise<void> {
  await fs.mkdir(path.dirname(targetFilePath), { recursive: true });
  await fs.writeFile(targetFilePath, output.data);

  if (output.assets && output.assets.length > 0) {
    const baseDir = path.dirname(targetFilePath);
    for (const asset of output.assets) {
      const assetPath = path.join(baseDir, asset.relativePath);
      await fs.mkdir(path.dirname(assetPath), { recursive: true });
      await fs.writeFile(assetPath, asset.buffer);
    }
  }
}

export function renderPlainText(doc: CaptureDocument): string {
  return doc.blocks.map(blockToPlainText).filter(Boolean).join('\n\n');
}

function blockToPlainText(block: CaptureBlock): string {
  switch (block.type) {
    case 'heading':
      return block.text;
    case 'text':
      return block.text;
    case 'code':
      return block.code;
    case 'table':
      return tableToDelimited(block, '\t');
    case 'list':
      return block.items
        .map((item, idx) => (block.ordered ? `${idx + 1}. ${item.text}` : `- ${item.text}`))
        .join('\n');
    case 'diagram':
      return block.source ?? `[Diagram: ${block.diagramKind}]`;
    case 'link':
      return `${block.text} (${block.url})`;
    case 'image':
      return block.alt ? `[Image: ${block.alt}]` : `[Image ${block.width ?? '?'}x${block.height ?? '?'}]`;
    case 'unknown':
      return block.rawText ?? `[Unknown block: ${block.reason}]`;
  }
}

export function renderMarkdown(doc: CaptureDocument): { markdown: string; assets: ExportAsset[] } {
  const assets: ExportAsset[] = [];
  let imageCounter = 1;

  const parts = doc.blocks.map((block) => {
    switch (block.type) {
      case 'heading':
        return `${'#'.repeat(block.level)} ${block.text}`;
      case 'text':
        return block.text;
      case 'code':
        return `\`\`\`${block.language ?? ''}\n${block.code}\n\`\`\``;
      case 'table':
        return tableToMarkdown(block);
      case 'list':
        return block.items
          .map((item, idx) => {
            const prefix = block.ordered ? `${idx + 1}.` : '-';
            const check = item.checked !== undefined ? `[${item.checked ? 'x' : ' '}] ` : '';
            return `${prefix} ${check}${item.text}`;
          })
          .join('\n');
      case 'diagram':
        if (block.source) {
          const lang = block.diagramKind === 'mermaid' ? 'mermaid' : 'text';
          const note = block.isApproximateSource ? '\n<!-- Approximate reconstructed source -->\n' : '';
          return `${note}\`\`\`${lang}\n${block.source}\n\`\`\``;
        }
        return `> [Diagram: ${block.diagramKind}]`;
      case 'link':
        return `[${block.text}](${block.url})`;
      case 'image': {
        const ext =
          block.mimeType === 'image/svg+xml'
            ? 'svg'
            : block.mimeType === 'image/jpeg'
              ? 'jpg'
              : block.mimeType === 'image/webp'
                ? 'webp'
                : 'png';
        const relPath = `assets/image_${imageCounter++}.${ext}`;
        assets.push({ relativePath: relPath, buffer: Buffer.from(block.dataBase64, 'base64') });
        return `![${block.alt ?? 'Captured image'}](${relPath})`;
      }
      case 'unknown':
        return block.rawText ?? `<!-- Unknown: ${block.reason} -->`;
    }
  });

  return { markdown: parts.join('\n\n'), assets };
}

export function renderHtml(doc: CaptureDocument): string {
  const esc = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const body = doc.blocks
    .map((block) => {
      switch (block.type) {
        case 'heading':
          return `<h${block.level}>${esc(block.text)}</h${block.level}>`;
        case 'text':
          return `<p>${esc(block.text).replace(/\r?\n/g, '<br/>')}</p>`;
        case 'code':
          return `<pre><code class="language-${esc(block.language ?? 'plaintext')}">${esc(block.code)}</code></pre>`;
        case 'table':
          return tableToHtml(block);
        case 'list': {
          const tag = block.ordered ? 'ol' : 'ul';
          return `<${tag}>${block.items.map((i) => `<li>${esc(i.text)}</li>`).join('')}</${tag}>`;
        }
        case 'diagram':
          return block.source
            ? `<pre class="diagram">${esc(block.source)}</pre>`
            : `<p><em>[Diagram: ${esc(block.diagramKind)}]</em></p>`;
        case 'link':
          return `<p><a href="${esc(block.url)}">${esc(block.text)}</a></p>`;
        case 'image':
          return `<img src="data:${block.mimeType};base64,${block.dataBase64}" alt="${esc(block.alt ?? 'Captured image')}" />`;
        case 'unknown':
          return `<p>${esc(block.rawText ?? block.reason)}</p>`;
      }
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${esc(doc.title ?? 'ClipVerse Capture')}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; line-height: 1.5; max-width: 900px; margin: 24px auto; padding: 0 16px; }
  pre { background: #1e1e1e; color: #d4d4d4; padding: 12px; border-radius: 6px; overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; margin: 12px 0; }
  th, td { border: 1px solid #ccc; padding: 6px 10px; text-align: left; }
  th { background: #f4f4f4; }
  img { max-width: 100%; height: auto; }
</style>
</head>
<body>
${body}
</body>
</html>`;
}

export function renderRtf(doc: CaptureDocument): string {
  const plain = renderPlainText(doc);
  const escaped = plain
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\r?\n/g, '\\par\n');
  return `{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Segoe UI;}}\\fs22 ${escaped}}`;
}

function renderTablesDelimited(doc: CaptureDocument, delimiter: ',' | '\t'): string {
  const tables = doc.blocks.filter((b): b is TableBlock => b.type === 'table');
  if (tables.length === 0) {
    return renderPlainText(doc);
  }
  return tables.map((t) => tableToDelimited(t, delimiter)).join('\n\n');
}

async function extractFirstImageBuffer(
  doc: CaptureDocument,
  target: 'png' | 'jpeg' | 'webp',
): Promise<Buffer> {
  const imgBlock = doc.blocks.find((b) => b.type === 'image');
  if (!imgBlock || imgBlock.type !== 'image') {
    throw new Error('Capture document does not contain an image block.');
  }
  const raw = Buffer.from(imgBlock.dataBase64, 'base64');
  if (imgBlock.mimeType === 'image/svg+xml' && target === 'png') {
    return convertImageFormat(raw, 'png');
  }
  return convertImageFormat(raw, target);
}

function extractFirstSvg(doc: CaptureDocument): string {
  for (const b of doc.blocks) {
    if (b.type === 'image' && b.svgSource) return b.svgSource;
    if (b.type === 'diagram' && b.diagramKind === 'svg' && b.source) return b.source;
  }
  throw new Error('No original SVG source exists in this capture.');
}

async function renderXlsx(doc: CaptureDocument): Promise<Buffer> {
  const tables = doc.blocks.filter((b): b is TableBlock => b.type === 'table');
  const firstTable: TableBlock = tables[0] ?? {
    id: 'fallback',
    type: 'table',
    headers: ['Content'],
    rows: [[{ text: renderPlainText(doc) }]],
    hasHeaderRow: true,
    confidence: 1,
    provenance: { method: doc.extractionMethod, providerId: 'export-engine', timestamp: doc.createdAt },
  };

  const escXml = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const allRows = [firstTable.headers, ...firstTable.rows.map((r) => r.map((c) => c.text))];
  const rowsXml = allRows
    .map((row, rIdx) => {
      const cellsXml = row
        .map((val, cIdx) => {
          const colLetter = columnIndexToLetter(cIdx);
          return `<c r="${colLetter}${rIdx + 1}" t="inlineStr"><is><t>${escXml(val)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rIdx + 1}">${cellsXml}</row>`;
    })
    .join('');

  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`,
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
  );
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="ClipVerse" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`,
  );
  zip.file(
    'xl/worksheets/sheet1.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowsXml}</sheetData>
</worksheet>`,
  );

  return zip.generateAsync({ type: 'nodebuffer' });
}

function columnIndexToLetter(index: number): string {
  let n = index;
  let result = '';
  while (n >= 0) {
    result = String.fromCharCode((n % 26) + 65) + result;
    n = Math.floor(n / 26) - 1;
  }
  return result;
}

async function renderDocx(doc: CaptureDocument): Promise<Buffer> {
  const escXml = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const lines = renderPlainText(doc).split(/\r?\n/);
  const paragraphs = lines
    .map((line) => `<w:p><w:r><w:t xml:space="preserve">${escXml(line)}</w:t></w:r></w:p>`)
    .join('');

  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${paragraphs}<w:sectPr/></w:body>
</w:document>`,
  );

  return zip.generateAsync({ type: 'nodebuffer' });
}

function renderPdf(doc: CaptureDocument): Buffer {
  const rawLines = renderPlainText(doc).split(/\r?\n/).slice(0, 200);
  const escPdf = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

  const streamLines: string[] = ['BT', '/F1 10 Tf', '40 760 Td', '14 TL'];
  for (const line of rawLines) {
    const safe = escPdf(line.slice(0, 100));
    streamLines.push(`(${safe}) Tj T*`);
  }
  streamLines.push('ET');
  const contentStream = streamLines.join('\n');

  const objects: string[] = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${Buffer.byteLength(contentStream, 'utf8')} >> stream\n${contentStream}\nendstream endobj`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj + '\n';
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

async function renderZipBundle(doc: CaptureDocument): Promise<Buffer> {
  const zip = new JSZip();
  const { markdown, assets } = renderMarkdown(doc);
  zip.file('capture.md', markdown);
  zip.file('capture.html', renderHtml(doc));
  zip.file('capture.json', JSON.stringify(doc, null, 2));
  zip.file('capture.txt', renderPlainText(doc));

  for (const asset of assets) {
    zip.file(asset.relativePath, asset.buffer);
  }
  const tables = doc.blocks.filter((b): b is TableBlock => b.type === 'table');
  tables.forEach((t, idx) => {
    zip.file(`table_${idx + 1}.csv`, tableToDelimited(t, ','));
    zip.file(`table_${idx + 1}.json`, tableToJson(t));
  });

  return zip.generateAsync({ type: 'nodebuffer' });
}
