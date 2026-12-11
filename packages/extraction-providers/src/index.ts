import fs from 'node:fs/promises';
import path from 'node:path';
import {
  CapturePipeline,
  CaptureRequest,
  detectIndentationStyle,
  ExtractionProvider,
  parseStructuredMarkdownToBlocks,
  ProviderCapability,
  StrategyRegistry,
} from '@clipverse/capture-core';
import {
  CaptureBlock,
  CaptureDocument,
  createCaptureDocument,
  createProvenance,
} from '@clipverse/content-model';
import { cropImage, inspectImage, stitchImagesVertically } from '@clipverse/image-engine';
import { LocalOcrEngine } from '@clipverse/ocr-engine';
import { CaptureMode, generateId } from '@clipverse/shared';
import {
  extractTableFromOcrLines,
  parseDelimitedTable,
  parseMarkdownTable,
} from '@clipverse/table-engine';

const ALL_TEXT_MODES: CaptureMode[] = ['smart-copy', 'active-panel', 'full-content', 'smart-object'];
const VISUAL_MODES: CaptureMode[] = ['smart-copy', 'region-capture', 'active-panel', 'window-capture', 'smart-object'];

export class EditorExtractionProvider implements ExtractionProvider {
  readonly id = 'editor-extraction';
  readonly name = 'VS Code Editor Extraction';
  readonly method = 'vscode-api' as const;
  readonly priority = 10;
  readonly supportedModes: CaptureMode[] = ALL_TEXT_MODES;

  async detectCapability(request: CaptureRequest): Promise<ProviderCapability> {
    const text = request.selectedText ?? (request.mode === 'full-content' ? request.documentText : undefined);
    if (text && text.trim().length > 0 && request.sourceHint?.kind !== 'terminal') {
      return { available: true, confidence: 0.99 };
    }
    return { available: false, confidence: 0, reason: 'No active editor text or selection provided.' };
  }

  async extract(request: CaptureRequest): Promise<CaptureDocument> {
    const rawText =
      request.selectedText && request.selectedText.length > 0
        ? request.selectedText
        : (request.documentText ?? '');

    const lang = request.languageId ?? request.sourceHint?.languageId;
    const prov = createProvenance(this.method, this.id);

    if (lang === 'markdown' || lang === 'mdx') {
      const blocks = parseStructuredMarkdownToBlocks(rawText, this.method, this.id);
      return createCaptureDocument({
        captureMode: request.mode,
        extractionMethod: this.method,
        source: request.sourceHint ?? { kind: 'editor', languageId: lang },
        blocks,
      });
    }

    const mdTable = parseMarkdownTable(rawText, this.method, this.id);
    if (mdTable) {
      return createCaptureDocument({
        captureMode: request.mode,
        extractionMethod: this.method,
        source: request.sourceHint ?? { kind: 'editor', languageId: lang },
        blocks: [mdTable],
      });
    }

    const blocks: CaptureBlock[] = [
      {
        id: generateId('code'),
        type: 'code',
        code: rawText,
        language: lang,
        indentationStyle: detectIndentationStyle(rawText),
        lineCount: rawText.split(/\r?\n/).length,
        confidence: 0.99,
        provenance: prov,
      },
    ];

    return createCaptureDocument({
      captureMode: request.mode,
      extractionMethod: this.method,
      source: request.sourceHint ?? { kind: 'editor', languageId: lang },
      blocks,
    });
  }
}

export class NotebookExtractionProvider implements ExtractionProvider {
  readonly id = 'notebook-extraction';
  readonly name = 'VS Code Notebook Extraction';
  readonly method = 'vscode-api' as const;
  readonly priority = 12;
  readonly supportedModes: CaptureMode[] = ['smart-copy', 'active-panel', 'full-content'];

  async detectCapability(request: CaptureRequest): Promise<ProviderCapability> {
    if (request.notebookCells && request.notebookCells.length > 0) {
      return { available: true, confidence: 0.98 };
    }
    return { available: false, confidence: 0, reason: 'No notebook cells in request.' };
  }

  async extract(request: CaptureRequest): Promise<CaptureDocument> {
    const cells = request.notebookCells ?? [];
    const blocks: CaptureBlock[] = [];
    const prov = createProvenance(this.method, this.id);

    for (const cell of cells) {
      if (cell.kind === 'markdown') {
        blocks.push(...parseStructuredMarkdownToBlocks(cell.content, this.method, this.id));
      } else if (cell.kind === 'code') {
        blocks.push({
          id: generateId('code'),
          type: 'code',
          code: cell.content,
          language: cell.language ?? 'python',
          indentationStyle: detectIndentationStyle(cell.content),
          lineCount: cell.content.split(/\r?\n/).length,
          confidence: 0.99,
          provenance: prov,
        });
      } else {
        const table = parseMarkdownTable(cell.content, this.method, this.id) ??
          parseDelimitedTable(cell.content, undefined, this.method, this.id);
        if (table) {
          blocks.push(table);
        } else {
          blocks.push({
            id: generateId('txt'),
            type: 'text',
            text: cell.content,
            isParagraph: true,
            confidence: 0.95,
            provenance: prov,
          });
        }
      }
    }

    return createCaptureDocument({
      captureMode: request.mode,
      extractionMethod: this.method,
      source: request.sourceHint ?? { kind: 'notebook' },
      blocks,
    });
  }
}

export class WorkspaceResourceProvider implements ExtractionProvider {
  readonly id = 'workspace-resource';
  readonly name = 'Original Workspace Resource Extraction';
  readonly method = 'workspace-resource' as const;
  readonly priority = 15;
  readonly supportedModes: CaptureMode[] = ['smart-copy', 'active-panel', 'full-content'];

  async detectCapability(request: CaptureRequest): Promise<ProviderCapability> {
    if (!request.filePath) {
      return { available: false, confidence: 0, reason: 'No workspace file path provided.' };
    }
    const ext = path.extname(request.filePath).toLowerCase();
    const supported = ['.png', '.jpg', '.jpeg', '.webp', '.svg', '.md', '.txt', '.json', '.csv', '.tsv'];
    if (supported.includes(ext)) {
      return { available: true, confidence: 0.97 };
    }
    return { available: false, confidence: 0, reason: `Extension ${ext} handled by editor or fallback.` };
  }

  async extract(request: CaptureRequest): Promise<CaptureDocument> {
    const filePath = request.filePath!;
    const ext = path.extname(filePath).toLowerCase();
    const prov = createProvenance(this.method, this.id);
    const buf = await fs.readFile(filePath);

    if (ext === '.svg') {
      const svgText = buf.toString('utf8');
      return createCaptureDocument({
        captureMode: request.mode,
        extractionMethod: this.method,
        source: { kind: 'workspace-file', uri: filePath },
        title: path.basename(filePath),
        blocks: [
          {
            id: generateId('img'),
            type: 'image',
            mimeType: 'image/svg+xml',
            dataBase64: buf.toString('base64'),
            svgSource: svgText,
            isOriginalAsset: true,
            hasTransparency: true,
            confidence: 1,
            provenance: prov,
          },
        ],
      });
    }

    if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp') {
      const info = await inspectImage(buf);
      const mimeType =
        ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      return createCaptureDocument({
        captureMode: request.mode,
        extractionMethod: this.method,
        source: { kind: 'workspace-file', uri: filePath },
        title: path.basename(filePath),
        blocks: [
          {
            id: generateId('img'),
            type: 'image',
            mimeType,
            dataBase64: buf.toString('base64'),
            width: info.width,
            height: info.height,
            hasTransparency: info.hasAlpha,
            isOriginalAsset: true,
            confidence: 1,
            provenance: prov,
          },
        ],
      });
    }

    const text = buf.toString('utf8');
    if (ext === '.csv' || ext === '.tsv') {
      const table = parseDelimitedTable(text, ext === '.tsv' ? '\t' : ',', this.method, this.id);
      if (table) {
        return createCaptureDocument({
          captureMode: request.mode,
          extractionMethod: this.method,
          source: { kind: 'workspace-file', uri: filePath },
          title: path.basename(filePath),
          blocks: [table],
        });
      }
    }

    if (ext === '.md') {
      return createCaptureDocument({
        captureMode: request.mode,
        extractionMethod: this.method,
        source: { kind: 'workspace-file', uri: filePath },
        title: path.basename(filePath),
        blocks: parseStructuredMarkdownToBlocks(text, this.method, this.id),
      });
    }

    return createCaptureDocument({
      captureMode: request.mode,
      extractionMethod: this.method,
      source: { kind: 'workspace-file', uri: filePath },
      title: path.basename(filePath),
      blocks: [
        {
          id: generateId('code'),
          type: 'code',
          code: text,
          language: ext.slice(1) || undefined,
          indentationStyle: detectIndentationStyle(text),
          lineCount: text.split(/\r?\n/).length,
          confidence: 0.99,
          provenance: prov,
        },
      ],
    });
  }
}

export class NativeCopyProvider implements ExtractionProvider {
  readonly id = 'native-copy';
  readonly name = 'Supported Native Copy Command';
  readonly method = 'native-copy' as const;
  readonly priority = 20;
  readonly supportedModes: CaptureMode[] = ['smart-copy', 'active-panel'];

  async detectCapability(request: CaptureRequest): Promise<ProviderCapability> {
    if (request.nativeClipboardText && request.nativeClipboardText.trim().length > 0) {
      return { available: true, confidence: 0.94 };
    }
    return { available: false, confidence: 0, reason: 'No native copy payload available.' };
  }

  async extract(request: CaptureRequest): Promise<CaptureDocument> {
    const text = request.nativeClipboardText ?? '';
    const blocks = parseStructuredMarkdownToBlocks(text, this.method, this.id);
    return createCaptureDocument({
      captureMode: request.mode,
      extractionMethod: this.method,
      source: request.sourceHint ?? { kind: 'unknown' },
      blocks,
    });
  }
}

export class TerminalExtractionProvider implements ExtractionProvider {
  readonly id = 'terminal-extraction';
  readonly name = 'Integrated Terminal Extraction';
  readonly method = 'vscode-api' as const;
  readonly priority = 22;
  readonly supportedModes: CaptureMode[] = ['smart-copy', 'active-panel', 'full-content'];

  async detectCapability(request: CaptureRequest): Promise<ProviderCapability> {
    if (request.terminalText && request.terminalText.trim().length > 0) {
      return { available: true, confidence: 0.95 };
    }
    return { available: false, confidence: 0, reason: 'No terminal selection or shell buffer available.' };
  }

  async extract(request: CaptureRequest): Promise<CaptureDocument> {
    const text = request.terminalText ?? '';
    return createCaptureDocument({
      captureMode: request.mode,
      extractionMethod: this.method,
      source: request.sourceHint ?? { kind: 'terminal' },
      blocks: [
        {
          id: generateId('code'),
          type: 'code',
          code: text,
          language: 'shellsession',
          indentationStyle: detectIndentationStyle(text),
          lineCount: text.split(/\r?\n/).length,
          confidence: 0.95,
          provenance: createProvenance(this.method, this.id),
        },
      ],
    });
  }
}

export class DiagnosticsExtractionProvider implements ExtractionProvider {
  readonly id = 'diagnostics-extraction';
  readonly name = 'Problems & Diagnostics Extraction';
  readonly method = 'vscode-api' as const;
  readonly priority = 24;
  readonly supportedModes: CaptureMode[] = ['smart-copy', 'active-panel', 'full-content'];

  async detectCapability(request: CaptureRequest): Promise<ProviderCapability> {
    if (request.diagnosticsText && request.diagnosticsText.trim().length > 0) {
      return { available: true, confidence: 0.97 };
    }
    return { available: false, confidence: 0, reason: 'No diagnostics payload available.' };
  }

  async extract(request: CaptureRequest): Promise<CaptureDocument> {
    const text = request.diagnosticsText ?? '';
    const table = parseDelimitedTable(text, '\t', this.method, this.id);
    return createCaptureDocument({
      captureMode: request.mode,
      extractionMethod: this.method,
      source: request.sourceHint ?? { kind: 'problems' },
      blocks: table
        ? [table]
        : [
            {
              id: generateId('txt'),
              type: 'text',
              text,
              isParagraph: true,
              confidence: 0.97,
              provenance: createProvenance(this.method, this.id),
            },
          ],
    });
  }
}

export class AccessibilityExtractionProvider implements ExtractionProvider {
  readonly id = 'accessibility-extraction';
  readonly name = 'OS Accessibility Tree Extraction';
  readonly method = 'accessibility' as const;
  readonly priority = 40;
  readonly supportedModes: CaptureMode[] = ['smart-copy', 'active-panel', 'window-capture', 'smart-object'];

  async detectCapability(request: CaptureRequest): Promise<ProviderCapability> {
    if (request.accessibilityText && request.accessibilityText.trim().length > 0) {
      return { available: true, confidence: 0.88 };
    }
    return { available: false, confidence: 0, reason: 'No accessibility tree text extracted.' };
  }

  async extract(request: CaptureRequest): Promise<CaptureDocument> {
    const text = request.accessibilityText ?? '';
    const blocks = parseStructuredMarkdownToBlocks(text, this.method, this.id);
    return createCaptureDocument({
      captureMode: request.mode,
      extractionMethod: this.method,
      source: request.sourceHint ?? { kind: 'webview' },
      blocks,
    });
  }
}

export class TableExtractionProvider implements ExtractionProvider {
  readonly id = 'table-extraction';
  readonly name = 'Structured Table Extraction';
  readonly method = 'vscode-api' as const;
  readonly priority = 45;
  readonly supportedModes: CaptureMode[] = ['smart-copy', 'smart-object'];

  async detectCapability(request: CaptureRequest): Promise<ProviderCapability> {
    const raw = request.selectedText ?? request.nativeClipboardText ?? request.accessibilityText;
    if (!raw) return { available: false, confidence: 0, reason: 'No text input for table parsing.' };
    if (parseMarkdownTable(raw) || parseDelimitedTable(raw)) {
      return { available: true, confidence: 0.92 };
    }
    return { available: false, confidence: 0, reason: 'Input does not match a structured table.' };
  }

  async extract(request: CaptureRequest): Promise<CaptureDocument> {
    const raw = request.selectedText ?? request.nativeClipboardText ?? request.accessibilityText ?? '';
    const table = parseMarkdownTable(raw, this.method, this.id) ??
      parseDelimitedTable(raw, undefined, this.method, this.id);
    if (!table) {
      throw new Error('Failed to extract structured table.');
    }
    return createCaptureDocument({
      captureMode: request.mode,
      extractionMethod: this.method,
      source: request.sourceHint,
      blocks: [table],
    });
  }
}

export class ImageExtractionProvider implements ExtractionProvider {
  readonly id = 'image-extraction';
  readonly name = 'Image & SVG Asset Extraction';
  readonly method = 'vscode-api' as const;
  readonly priority = 50;
  readonly supportedModes: CaptureMode[] = VISUAL_MODES;

  async detectCapability(request: CaptureRequest): Promise<ProviderCapability> {
    if (request.svgSource || (request.imageBuffer && request.preferOriginalAsset)) {
      return { available: true, confidence: 0.96 };
    }
    return { available: false, confidence: 0, reason: 'No direct image or SVG asset in request.' };
  }

  async extract(request: CaptureRequest): Promise<CaptureDocument> {
    const prov = createProvenance(this.method, this.id);
    if (request.svgSource) {
      return createCaptureDocument({
        captureMode: request.mode,
        extractionMethod: this.method,
        source: request.sourceHint,
        blocks: [
          {
            id: generateId('img'),
            type: 'image',
            mimeType: 'image/svg+xml',
            dataBase64: Buffer.from(request.svgSource, 'utf8').toString('base64'),
            svgSource: request.svgSource,
            isOriginalAsset: true,
            hasTransparency: true,
            confidence: 1,
            provenance: prov,
          },
        ],
      });
    }

    let buf = request.imageBuffer!;
    if (request.region) {
      buf = await cropImage(buf, request.region);
    }
    const info = await inspectImage(buf);
    return createCaptureDocument({
      captureMode: request.mode,
      extractionMethod: this.method,
      source: request.sourceHint,
      blocks: [
        {
          id: generateId('img'),
          type: 'image',
          mimeType: request.imageMimeType ?? 'image/png',
          dataBase64: buf.toString('base64'),
          width: info.width,
          height: info.height,
          hasTransparency: info.hasAlpha,
          isOriginalAsset: Boolean(request.preferOriginalAsset),
          confidence: 0.98,
          provenance: prov,
        },
      ],
    });
  }
}

export class ScreenCaptureProvider implements ExtractionProvider {
  readonly id = 'screen-capture';
  readonly name = 'User-Authorized Screen Capture';
  readonly method = 'screen-capture' as const;
  readonly priority = 60;
  readonly supportedModes: CaptureMode[] = ['region-capture', 'active-panel', 'window-capture'];

  async detectCapability(request: CaptureRequest): Promise<ProviderCapability> {
    if (request.imageBuffer && request.imageBuffer.length > 0) {
      return { available: true, confidence: 0.95 };
    }
    return { available: false, confidence: 0, reason: 'No captured screen image buffer available.' };
  }

  async extract(request: CaptureRequest): Promise<CaptureDocument> {
    let buf = request.imageBuffer!;
    if (request.region) {
      buf = await cropImage(buf, request.region);
    }
    const info = await inspectImage(buf);
    return createCaptureDocument({
      captureMode: request.mode,
      extractionMethod: this.method,
      source: request.sourceHint ?? { kind: 'screen-region' },
      blocks: [
        {
          id: generateId('img'),
          type: 'image',
          mimeType: 'image/png',
          dataBase64: buf.toString('base64'),
          width: info.width,
          height: info.height,
          hasTransparency: info.hasAlpha,
          isOriginalAsset: false,
          confidence: 0.95,
          provenance: createProvenance(this.method, this.id),
        },
      ],
    });
  }
}

export class ScrollCaptureProvider implements ExtractionProvider {
  readonly id = 'scroll-capture';
  readonly name = 'Scrollable Capture & Stitching';
  readonly method = 'screen-capture' as const;
  readonly priority = 65;
  readonly supportedModes: CaptureMode[] = ['full-content'];

  async detectCapability(request: CaptureRequest): Promise<ProviderCapability> {
    if (request.scrollFrames && request.scrollFrames.length > 0) {
      return { available: true, confidence: 0.9 };
    }
    return { available: false, confidence: 0, reason: 'No scroll frames captured.' };
  }

  async extract(request: CaptureRequest): Promise<CaptureDocument> {
    const stitched = await stitchImagesVertically(request.scrollFrames!);
    return createCaptureDocument({
      captureMode: request.mode,
      extractionMethod: this.method,
      source: request.sourceHint ?? { kind: 'webview' },
      warnings:
        stitched.detectedOverlapsPx.every((o) => o === 0) && stitched.stitchedFrames > 1
          ? ['No overlapping regions detected between scroll frames; frames were concatenated vertically.']
          : undefined,
      blocks: [
        {
          id: generateId('img'),
          type: 'image',
          mimeType: 'image/png',
          dataBase64: stitched.buffer.toString('base64'),
          width: stitched.width,
          height: stitched.height,
          isOriginalAsset: false,
          confidence: 0.9,
          provenance: createProvenance(
            this.method,
            this.id,
            `Stitched ${stitched.stitchedFrames} frames`,
          ),
        },
      ],
    });
  }
}

export class OCRExtractionProvider implements ExtractionProvider {
  readonly id = 'ocr-extraction';
  readonly name = 'Local Tesseract OCR Extraction';
  readonly method = 'ocr' as const;
  readonly priority = 80;
  readonly supportedModes: CaptureMode[] = ['smart-copy', 'region-capture', 'active-panel', 'window-capture', 'smart-object'];

  constructor(private readonly ocrEngine: LocalOcrEngine) {}

  async detectCapability(request: CaptureRequest): Promise<ProviderCapability> {
    if (request.imageBuffer && request.imageBuffer.length > 0) {
      return { available: true, confidence: 0.78 };
    }
    return { available: false, confidence: 0, reason: 'No image buffer available for OCR.' };
  }

  async extract(request: CaptureRequest): Promise<CaptureDocument> {
    let buf = request.imageBuffer!;
    if (request.region) {
      buf = await cropImage(buf, request.region);
    }

    const ocrResult = await this.ocrEngine.recognize(buf, {
      language: request.ocrLanguage ?? 'eng',
      cancellationToken: request.cancellationToken,
      timeoutMs: request.timeoutMs,
    });

    const prov = createProvenance(
      this.method,
      this.id,
      `Tesseract OCR (${ocrResult.durationMs}ms, inverted=${ocrResult.preprocessedInverted})`,
    );

    const blocks: CaptureBlock[] = [];
    const tableAttempt = extractTableFromOcrLines(ocrResult.lines);
    if (tableAttempt.table && tableAttempt.confidence >= 0.7) {
      blocks.push(tableAttempt.table);
    } else {
      blocks.push({
        id: generateId('txt'),
        type: 'text',
        text: ocrResult.text,
        isParagraph: true,
        isNonSelectableSource: true,
        confidence: ocrResult.confidence,
        lowConfidenceSpans: ocrResult.lowConfidenceSpans,
        provenance: prov,
      });
    }

    return createCaptureDocument({
      captureMode: request.mode,
      extractionMethod: this.method,
      source: request.sourceHint ?? { kind: 'screen-region' },
      warnings:
        ocrResult.confidence < 0.72
          ? ['OCR confidence is below 72%. Please review highlighted characters before copying.']
          : undefined,
      blocks,
    });
  }
}

export function createDefaultRegistry(ocrEngine: LocalOcrEngine): StrategyRegistry {
  const registry = new StrategyRegistry();
  registry.register(new EditorExtractionProvider());
  registry.register(new NotebookExtractionProvider());
  registry.register(new WorkspaceResourceProvider());
  registry.register(new NativeCopyProvider());
  registry.register(new TerminalExtractionProvider());
  registry.register(new DiagnosticsExtractionProvider());
  registry.register(new AccessibilityExtractionProvider());
  registry.register(new TableExtractionProvider());
  registry.register(new ImageExtractionProvider());
  registry.register(new ScreenCaptureProvider());
  registry.register(new ScrollCaptureProvider());
  registry.register(new OCRExtractionProvider(ocrEngine));
  return registry;
}

export function createDefaultPipeline(ocrEngine: LocalOcrEngine): CapturePipeline {
  return new CapturePipeline(createDefaultRegistry(ocrEngine));
}
