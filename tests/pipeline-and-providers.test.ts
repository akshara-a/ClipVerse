import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { createDefaultPipeline } from '@clipverse/extraction-providers';
import { LocalOcrEngine } from '@clipverse/ocr-engine';
import { createCancellationTokenSource } from '@clipverse/shared';

describe('CapturePipeline & Extraction Providers', () => {
  const ocrEngine = new LocalOcrEngine();
  const pipeline = createDefaultPipeline(ocrEngine);

  it('extracts selectable TypeScript code and preserves nested indentation', async () => {
    const code = [
      'export function greet(name: string): string {',
      '    if (name) {',
      '        return `Hello, ${name}`;',
      '    }',
      '    return "Hello";',
      '}',
    ].join('\n');

    const result = await pipeline.execute({
      mode: 'smart-copy',
      selectedText: code,
      languageId: 'typescript',
    });

    expect(result.document.extractionMethod).toBe('vscode-api');
    expect(result.document.blocks).toHaveLength(1);
    const block = result.document.blocks[0]!;
    expect(block.type).toBe('code');
    if (block.type === 'code') {
      expect(block.code).toBe(code);
      expect(block.indentationStyle).toBe('spaces');
      expect(block.lineCount).toBe(6);
    }
  });

  it('normalizes mixed Markdown content into headings, diagrams, tables, lists, and code', async () => {
    const md = [
      '# Architecture Overview',
      '',
      'ClipVerse processes captures locally.',
      '',
      '```mermaid',
      'flowchart LR',
      '  A --> B',
      '```',
      '',
      '| Provider | Priority |',
      '| --- | --- |',
      '| Editor | 10 |',
      '| OCR | 80 |',
      '',
      '- Fast',
      '- Local-first',
    ].join('\n');

    const result = await pipeline.execute({
      mode: 'smart-copy',
      selectedText: md,
      languageId: 'markdown',
    });

    const types = result.document.blocks.map((b) => b.type);
    expect(types).toEqual(['heading', 'text', 'diagram', 'table', 'list']);
  });

  it('prioritizes original workspace image/SVG assets over screenshot fallback', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'clipverse-test-'));
    try {
      const svgPath = path.join(tmpDir, 'diagram.svg');
      const svgContent = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40"/></svg>';
      await fs.writeFile(svgPath, svgContent, 'utf8');

      const dummyPng = await sharp({
        create: { width: 40, height: 40, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } },
      })
        .png()
        .toBuffer();

      const res = await pipeline.execute({
        mode: 'smart-copy',
        filePath: svgPath,
        imageBuffer: dummyPng,
      });

      expect(res.document.extractionMethod).toBe('workspace-resource');
      expect(res.document.blocks[0]?.type).toBe('image');
      if (res.document.blocks[0]?.type === 'image') {
        expect(res.document.blocks[0].isOriginalAsset).toBe(true);
        expect(res.document.blocks[0].svgSource).toBe(svgContent);
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('extracts notebook cells, terminal output, and accessibility fallback', async () => {
    const nbRes = await pipeline.execute({
      mode: 'smart-copy',
      notebookCells: [
        { kind: 'markdown', content: '## Data Analysis' },
        { kind: 'code', content: 'print(42)', language: 'python' },
        { kind: 'output', content: 'colA,colB\n1,2' },
      ],
    });
    expect(nbRes.document.blocks.map((b) => b.type)).toEqual(['heading', 'code', 'table']);

    const termRes = await pipeline.execute({
      mode: 'smart-copy',
      terminalText: 'npm ERR! code ENOENT',
    });
    expect(termRes.document.blocks[0]?.type).toBe('code');

    const a11yRes = await pipeline.execute({
      mode: 'smart-copy',
      accessibilityText: 'AI Response: Build succeeded in 1.2s',
    });
    expect(a11yRes.document.extractionMethod).toBe('accessibility');
  });

  it('respects cancellation tokens', async () => {
    const cts = createCancellationTokenSource();
    cts.cancel();

    await expect(
      pipeline.execute({
        mode: 'smart-copy',
        selectedText: 'hello',
        cancellationToken: cts.token,
      }),
    ).rejects.toThrow(/cancelled/i);
    cts.dispose();
  });
});
