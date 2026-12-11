import {
  BoundingBox,
  CancellationToken,
  CaptureMode,
  ExtractionMethod,
  generateId,
  withTimeout,
} from '@clipverse/shared';
import {
  CaptureBlock,
  CaptureDocument,
  CaptureSourceInfo,
  createCaptureDocument,
  createProvenance,
} from '@clipverse/content-model';
import { scanDocumentForSecrets, SecretScanResult } from '@clipverse/security';
import { parseMarkdownTable } from '@clipverse/table-engine';

export interface CaptureRequest {
  mode: CaptureMode;
  sourceHint?: CaptureSourceInfo;
  selectedText?: string;
  documentText?: string;
  languageId?: string;
  filePath?: string;
  imageBuffer?: Buffer;
  imageMimeType?: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/svg+xml';
  svgSource?: string;
  region?: BoundingBox;
  nativeClipboardText?: string;
  accessibilityText?: string;
  terminalText?: string;
  diagnosticsText?: string;
  notebookCells?: Array<{ kind: 'code' | 'markdown' | 'output'; content: string; language?: string; mimeType?: string }>;
  scrollFrames?: Buffer[];
  preferOriginalAsset?: boolean;
  ocrLanguage?: string;
  timeoutMs?: number;
  cancellationToken?: CancellationToken;
}

export interface ProviderCapability {
  available: boolean;
  confidence: number;
  reason?: string;
}

export interface ExtractionProvider {
  readonly id: string;
  readonly name: string;
  readonly method: ExtractionMethod;
  readonly priority: number; // Lower number = higher priority
  readonly supportedModes: CaptureMode[];
  detectCapability(request: CaptureRequest): Promise<ProviderCapability>;
  extract(request: CaptureRequest): Promise<CaptureDocument>;
}

export interface PipelineAttempt {
  providerId: string;
  method: ExtractionMethod;
  capability: ProviderCapability;
  succeeded: boolean;
  error?: string;
  durationMs: number;
}

export interface CapturePipelineResult {
  document: CaptureDocument;
  attempts: PipelineAttempt[];
  secretScan: SecretScanResult;
  usedFallback: boolean;
}

export class StrategyRegistry {
  private providers = new Map<string, ExtractionProvider>();

  register(provider: ExtractionProvider): void {
    this.providers.set(provider.id, provider);
  }

  unregister(providerId: string): void {
    this.providers.delete(providerId);
  }

  getAll(): ExtractionProvider[] {
    return [...this.providers.values()].sort((a, b) => a.priority - b.priority);
  }

  getForMode(mode: CaptureMode): ExtractionProvider[] {
    return this.getAll().filter((p) => p.supportedModes.includes(mode));
  }
}

export class CapturePipeline {
  constructor(private readonly registry: StrategyRegistry) {}

  async execute(request: CaptureRequest): Promise<CapturePipelineResult> {
    const candidates = this.registry.getForMode(request.mode);
    const attempts: PipelineAttempt[] = [];
    const timeoutMs = request.timeoutMs ?? 45_000;

    if (candidates.length === 0) {
      throw new Error(`No extraction providers registered for mode "${request.mode}".`);
    }

    const capableProviders: Array<{ provider: ExtractionProvider; cap: ProviderCapability }> = [];
    for (const provider of candidates) {
      if (request.cancellationToken?.isCancellationRequested) {
        throw new Error('Capture cancelled during capability detection.');
      }
      const cap = await provider.detectCapability(request);
      if (cap.available) {
        capableProviders.push({ provider, cap });
      } else {
        attempts.push({
          providerId: provider.id,
          method: provider.method,
          capability: cap,
          succeeded: false,
          error: cap.reason ?? 'Capability unavailable',
          durationMs: 0,
        });
      }
    }

    if (capableProviders.length === 0) {
      throw new Error(
        `No capable extraction provider available for mode "${request.mode}". Checks: ${attempts
          .map((a) => `${a.providerId}: ${a.error}`)
          .join('; ')}`,
      );
    }

    // Sort primarily by provider priority (original content before OCR/screenshot), then confidence
    capableProviders.sort((a, b) => {
      if (a.provider.priority !== b.provider.priority) {
        return a.provider.priority - b.provider.priority;
      }
      return b.cap.confidence - a.cap.confidence;
    });

    let lastError: Error | undefined;
    for (let i = 0; i < capableProviders.length; i++) {
      const { provider, cap } = capableProviders[i]!;
      if (request.cancellationToken?.isCancellationRequested) {
        throw new Error('Capture cancelled.');
      }

      const start = Date.now();
      try {
        const rawDoc = await withTimeout(
          provider.extract(request),
          timeoutMs,
          `Provider ${provider.id}`,
        );
        const normalizedDoc = normalizeCaptureDocument(rawDoc);
        const secretScan = scanDocumentForSecrets(normalizedDoc);
        if (secretScan.hasSensitiveContent) {
          normalizedDoc.sensitiveFindings = secretScan.summaries;
        }

        attempts.push({
          providerId: provider.id,
          method: provider.method,
          capability: cap,
          succeeded: true,
          durationMs: Date.now() - start,
        });

        return {
          document: normalizedDoc,
          attempts,
          secretScan,
          usedFallback: i > 0,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        lastError = err instanceof Error ? err : new Error(message);
        attempts.push({
          providerId: provider.id,
          method: provider.method,
          capability: cap,
          succeeded: false,
          error: message,
          durationMs: Date.now() - start,
        });
      }
    }

    throw lastError ?? new Error('All capable extraction providers failed.');
  }
}

export function normalizeCaptureDocument(doc: CaptureDocument): CaptureDocument {
  const blocks = doc.blocks.filter((b) => {
    if (b.type === 'text' || b.type === 'heading') return b.text.trim().length > 0;
    if (b.type === 'code') return b.code.length > 0;
    return true;
  });

  const confidences = blocks.map((b) => b.confidence);
  const overallConfidence =
    confidences.length > 0
      ? Number((confidences.reduce((s, c) => s + c, 0) / confidences.length).toFixed(3))
      : 0;

  return {
    ...doc,
    blocks,
    overallConfidence,
  };
}

export function parseStructuredMarkdownToBlocks(
  markdown: string,
  method: ExtractionMethod = 'vscode-api',
  providerId = 'markdown-normalizer',
): CaptureBlock[] {
  const lines = markdown.split(/\r?\n/);
  const blocks: CaptureBlock[] = [];
  const prov = createProvenance(method, providerId);

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;

    // Fenced code or mermaid diagram
    const fenceMatch = line.match(/^```([a-zA-Z0-9_-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || undefined;
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i]!)) {
        codeLines.push(lines[i]!);
        i++;
      }
      i++; // skip closing fence
      const code = codeLines.join('\n');
      if (lang === 'mermaid') {
        blocks.push({
          id: generateId('diag'),
          type: 'diagram',
          diagramKind: 'mermaid',
          source: code,
          isApproximateSource: false,
          confidence: 0.98,
          provenance: prov,
        });
      } else {
        blocks.push({
          id: generateId('code'),
          type: 'code',
          code,
          language: lang,
          indentationStyle: detectIndentationStyle(code),
          lineCount: codeLines.length,
          confidence: 0.99,
          provenance: prov,
        });
      }
      continue;
    }

    // Heading
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1]!.length as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({
        id: generateId('hdg'),
        type: 'heading',
        level,
        text: headingMatch[2]!.trim(),
        confidence: 0.99,
        provenance: prov,
      });
      i++;
      continue;
    }

    // Markdown table
    if (line.includes('|') && i + 1 < lines.length && /^\|?[\s:-]+\|/.test(lines[i + 1]!)) {
      const tableLines: string[] = [];
      while (i < lines.length && lines[i]!.includes('|')) {
        tableLines.push(lines[i]!);
        i++;
      }
      const table = parseMarkdownTable(tableLines.join('\n'), method, providerId);
      if (table) {
        blocks.push(table);
        continue;
      }
    }

    // List
    if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: Array<{ text: string; checked?: boolean }> = [];
      while (i < lines.length && /^\s*(?:[-*+]|\d+\.)\s+/.test(lines[i]!)) {
        const rawItem = lines[i]!.replace(/^\s*(?:[-*+]|\d+\.)\s+/, '');
        const checkMatch = rawItem.match(/^\[(x|X| )\]\s+(.*)$/);
        if (checkMatch) {
          items.push({
            text: checkMatch[2]!.trim(),
            checked: checkMatch[1]!.toLowerCase() === 'x',
          });
        } else {
          items.push({ text: rawItem.trim() });
        }
        i++;
      }
      blocks.push({
        id: generateId('lst'),
        type: 'list',
        ordered,
        items,
        confidence: 0.96,
        provenance: prov,
      });
      continue;
    }

    // Blank line
    if (line.trim().length === 0) {
      i++;
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim().length > 0 &&
      !/^```/.test(lines[i]!) &&
      !/^#{1,6}\s+/.test(lines[i]!) &&
      !/^\s*(?:[-*+]|\d+\.)\s+/.test(lines[i]!)
    ) {
      paraLines.push(lines[i]!);
      i++;
    }
    blocks.push({
      id: generateId('txt'),
      type: 'text',
      text: paraLines.join('\n'),
      isParagraph: true,
      confidence: 0.98,
      provenance: prov,
    });
  }

  return blocks;
}

export function detectIndentationStyle(code: string): 'spaces' | 'tabs' | 'mixed' {
  const lines = code.split(/\r?\n/);
  let spaces = 0;
  let tabs = 0;
  for (const l of lines) {
    if (l.startsWith(' ')) spaces++;
    else if (l.startsWith('\t')) tabs++;
  }
  if (spaces > 0 && tabs > 0) return 'mixed';
  if (tabs > 0) return 'tabs';
  return 'spaces';
}

export function createSimpleTextDocument(
  text: string,
  mode: CaptureRequest['mode'],
  method: ExtractionMethod,
  providerId: string,
  source?: CaptureSourceInfo,
): CaptureDocument {
  return createCaptureDocument({
    captureMode: mode,
    extractionMethod: method,
    source,
    blocks: [
      {
        id: generateId('txt'),
        type: 'text',
        text,
        isParagraph: true,
        confidence: 0.99,
        provenance: createProvenance(method, providerId),
      },
    ],
  });
}
