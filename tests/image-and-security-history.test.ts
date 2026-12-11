import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { createCaptureDocument, createProvenance } from '@clipverse/content-model';
import { HistoryStore } from '@clipverse/history-store';
import {
  cropImage,
  deduplicateImages,
  inspectImage,
  preprocessForOcr,
  stitchImagesVertically,
} from '@clipverse/image-engine';
import { formatCfHtml, UnsupportedPlatformAdapter } from '@clipverse/platform-adapters';
import { redactCaptureDocument, scanDocumentForSecrets } from '@clipverse/security';

describe('Image Engine, Security, History Store & Platform Adapters', () => {
  it('detects dark vs light theme images, crops, preprocesses, stitches, and deduplicates', async () => {
    const darkImg = await sharp({
      create: { width: 100, height: 80, channels: 3, background: { r: 20, g: 20, b: 24 } },
    })
      .png()
      .toBuffer();

    const lightImg = await sharp({
      create: { width: 100, height: 80, channels: 3, background: { r: 245, g: 245, b: 245 } },
    })
      .png()
      .toBuffer();

    const darkInfo = await inspectImage(darkImg);
    const lightInfo = await inspectImage(lightImg);
    expect(darkInfo.isDarkThemeLikely).toBe(true);
    expect(lightInfo.isDarkThemeLikely).toBe(false);

    const preDark = await preprocessForOcr(darkImg, { autoInvertDark: true, upscaleFactor: 2 });
    expect(preDark.inverted).toBe(true);
    expect(preDark.width).toBe(200);

    const cropped = await cropImage(darkImg, { x: 10, y: 10, width: 40, height: 30 });
    const croppedInfo = await inspectImage(cropped);
    expect(croppedInfo.width).toBe(40);
    expect(croppedInfo.height).toBe(30);

    const stitched = await stitchImagesVertically([darkImg, lightImg]);
    expect(stitched.stitchedFrames).toBe(2);
    expect(stitched.height).toBeGreaterThanOrEqual(80);

    const unique = deduplicateImages([darkImg, Buffer.from(darkImg), lightImg]);
    expect(unique).toHaveLength(2);
  });

  it('detects and redacts secrets and excludes sensitive captures from history by default', async () => {
    const prov = createProvenance('vscode-api', 'test');
    const doc = createCaptureDocument({
      captureMode: 'smart-copy',
      extractionMethod: 'vscode-api',
      blocks: [
        {
          id: 'c1',
          type: 'code',
          code: 'const aws = "AKIAIOSFODNN7EXAMPLE";\nconst db = "postgres://admin:supersecret@localhost:5432/db";',
          language: 'typescript',
          lineCount: 2,
          confidence: 1,
          provenance: prov,
        },
      ],
    });

    const scan = scanDocumentForSecrets(doc);
    expect(scan.hasSensitiveContent).toBe(true);
    expect(scan.findings.length).toBeGreaterThanOrEqual(2);

    const { redactedDocument } = redactCaptureDocument(doc);
    const redactedCode = redactedDocument.blocks[0]!.type === 'code' ? redactedDocument.blocks[0]!.code : '';
    expect(redactedCode).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(redactedCode).toContain('[REDACTED:');

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'clipverse-hist-'));
    try {
      const store = new HistoryStore({ storageFilePath: path.join(tmpDir, 'history.json') });
      const sensitiveRes = await store.add({ ...doc, sensitiveFindings: scan.summaries });
      expect(sensitiveRes.saved).toBe(false);

      const normalDoc = createCaptureDocument({
        captureMode: 'smart-copy',
        extractionMethod: 'vscode-api',
        blocks: [{ id: 't1', type: 'text', text: 'Safe capture text', confidence: 1, provenance: prov }],
      });
      const safeRes = await store.add(normalDoc);
      expect(safeRes.saved).toBe(true);
      expect(await store.list({ query: 'Safe' })).toHaveLength(1);

      await store.toggleFavorite(safeRes.entry!.id);
      expect(await store.list({ favoritesOnly: true })).toHaveLength(1);

      await store.clearAll();
      expect(await store.list()).toHaveLength(0);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('formats CF_HTML headers accurately and handles unsupported platforms gracefully', async () => {
    const cfHtml = formatCfHtml('<p>Hello</p>');
    expect(cfHtml).toContain('Version:0.9');
    expect(cfHtml).toContain('<!--StartFragment--><p>Hello</p><!--EndFragment-->');

    const unsupported = new UnsupportedPlatformAdapter('unsupported');
    const caps = await unsupported.getCapabilities();
    expect(caps.screenCapture).toBe(false);
    await expect(unsupported.captureRegionInteractive()).rejects.toThrow(/not supported/i);
  });
});
