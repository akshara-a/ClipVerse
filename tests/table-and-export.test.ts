import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { createCaptureDocument, createProvenance } from '@clipverse/content-model';
import { exportDocument, writeExportToFile } from '@clipverse/export-engine';
import {
  extractTableFromOcrLines,
  parseDelimitedTable,
  parseMarkdownTable,
  tableToMarkdown,
} from '@clipverse/table-engine';

describe('Table Engine & Export Engine', () => {
  it('parses Markdown tables with missing cells and large tables', () => {
    const md = [
      '| Name | Role | Notes |',
      '| --- | --- | --- |',
      '| Alice | Architect | |',
      '| Bob | Engineer | Lead |',
    ].join('\n');

    const table = parseMarkdownTable(md);
    expect(table).not.toBeNull();
    expect(table!.headers).toEqual(['Name', 'Role', 'Notes']);
    expect(table!.rows[0]![2]!.text).toBe('');
    expect(tableToMarkdown(table!)).toContain('| Alice | Architect |  |');

    // Large table (100 rows)
    const rows = Array.from({ length: 100 }, (_, i) => `row_${i}\tval_${i}`);
    const large = parseDelimitedTable(['key\tvalue', ...rows].join('\n'), '\t');
    expect(large?.rows).toHaveLength(100);
  });

  it('reconstructs tables from OCR bounding boxes and flags low-confidence cells', () => {
    const res = extractTableFromOcrLines(
      [
        {
          text: 'ColA ColB',
          confidence: 0.95,
          bbox: { x: 10, y: 10, width: 200, height: 20 },
          words: [
            { text: 'ColA', confidence: 0.95, bbox: { x: 10, y: 10, width: 40, height: 20 } },
            { text: 'ColB', confidence: 0.95, bbox: { x: 140, y: 10, width: 40, height: 20 } },
          ],
        },
        {
          text: 'Val1 Val2',
          confidence: 0.65,
          bbox: { x: 10, y: 40, width: 200, height: 20 },
          words: [
            { text: 'Val1', confidence: 0.92, bbox: { x: 10, y: 40, width: 40, height: 20 } },
            { text: 'Val2', confidence: 0.55, bbox: { x: 140, y: 40, width: 40, height: 20 } },
          ],
        },
      ],
      0.72,
    );

    expect(res.table).not.toBeNull();
    expect(res.table!.headers).toEqual(['ColA', 'ColB']);
    expect(res.table!.rows[0]![1]!.text).toBe('Val2');
    expect(res.table!.lowConfidenceCells).toEqual([{ row: 0, col: 1, confidence: 0.55 }]);
  });

  it('exports mixed-content documents to all supported formats including XLSX, DOCX, PDF, ZIP, and MD+assets', async () => {
    const pngBuf = await sharp({
      create: { width: 32, height: 32, channels: 4, background: { r: 30, g: 144, b: 255, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const prov = createProvenance('vscode-api', 'test');
    const doc = createCaptureDocument({
      captureMode: 'smart-copy',
      extractionMethod: 'vscode-api',
      title: 'Mixed Export Test',
      blocks: [
        { id: 'h1', type: 'heading', level: 1, text: 'Report', confidence: 1, provenance: prov },
        { id: 't1', type: 'text', text: 'Summary paragraph.', confidence: 1, provenance: prov },
        {
          id: 'tbl1',
          type: 'table',
          headers: ['Metric', 'Value'],
          rows: [[{ text: 'Latency' }, { text: '12ms' }]],
          hasHeaderRow: true,
          confidence: 1,
          provenance: prov,
        },
        {
          id: 'img1',
          type: 'image',
          mimeType: 'image/png',
          dataBase64: pngBuf.toString('base64'),
          width: 32,
          height: 32,
          isOriginalAsset: true,
          confidence: 1,
          provenance: prov,
        },
      ],
    });

    const formats = ['txt', 'markdown', 'html', 'json', 'csv', 'tsv', 'xlsx', 'png', 'jpeg', 'webp', 'pdf', 'docx', 'zip'] as const;
    for (const fmt of formats) {
      const out = await exportDocument(doc, fmt);
      expect(out.data.byteLength).toBeGreaterThan(0);
    }

    const pdfOut = await exportDocument(doc, 'pdf');
    expect(pdfOut.data.toString('utf8', 0, 5)).toBe('%PDF-');

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'clipverse-exp-'));
    try {
      const mdOut = await exportDocument(doc, 'markdown');
      const mdPath = path.join(tmpDir, 'capture.md');
      await writeExportToFile(mdOut, mdPath);
      const savedMd = await fs.readFile(mdPath, 'utf8');
      expect(savedMd).toContain('assets/image_1.png');
      const assetStat = await fs.stat(path.join(tmpDir, 'assets', 'image_1.png'));
      expect(assetStat.size).toBeGreaterThan(0);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
