import { createWorker, Worker } from 'tesseract.js';
import { preprocessForOcr } from '@clipverse/image-engine';
import { BoundingBox, CancellationToken, withTimeout } from '@clipverse/shared';
import { ConfidenceSpan } from '@clipverse/content-model';

export interface OcrWord {
  text: string;
  confidence: number;
  bbox: BoundingBox;
}

export interface OcrLine {
  text: string;
  confidence: number;
  bbox: BoundingBox;
  words: OcrWord[];
}

export interface OcrResult {
  text: string;
  confidence: number;
  lines: OcrLine[];
  lowConfidenceSpans: ConfidenceSpan[];
  preprocessedInverted: boolean;
  durationMs: number;
}

export interface OcrOptions {
  language?: string;
  cachePath?: string;
  upscaleFactor?: number;
  autoInvertDark?: boolean;
  preserveIndentation?: boolean;
  lowConfidenceThreshold?: number;
  timeoutMs?: number;
  cancellationToken?: CancellationToken;
}

export class LocalOcrEngine {
  private workerPromise: Promise<Worker> | null = null;
  private activeLanguage = 'eng';
  private cachePath?: string;

  constructor(cachePath?: string) {
    this.cachePath = cachePath;
  }

  private async getWorker(language: string, cachePath?: string): Promise<Worker> {
    if (this.workerPromise && this.activeLanguage === language) {
      return this.workerPromise;
    }
    if (this.workerPromise) {
      const old = await this.workerPromise.catch(() => null);
      if (old) await old.terminate();
      this.workerPromise = null;
    }
    this.activeLanguage = language;
    const resolvedCache = cachePath ?? this.cachePath;
    this.workerPromise = createWorker(language, 1, {
      ...(resolvedCache ? { cachePath: resolvedCache } : {}),
    });
    return this.workerPromise;
  }

  async recognize(imageBuffer: Buffer, options: OcrOptions = {}): Promise<OcrResult> {
    const start = Date.now();
    const {
      language = 'eng',
      cachePath,
      upscaleFactor = 2,
      autoInvertDark = true,
      preserveIndentation = true,
      lowConfidenceThreshold = 0.72,
      timeoutMs = 45_000,
      cancellationToken,
    } = options;

    if (cancellationToken?.isCancellationRequested) {
      throw new Error('OCR recognition cancelled before start.');
    }

    const preprocessed = await preprocessForOcr(imageBuffer, {
      upscaleFactor,
      autoInvertDark,
      grayscale: true,
      sharpen: true,
      normalizeContrast: true,
    });

    if (cancellationToken?.isCancellationRequested) {
      throw new Error('OCR recognition cancelled after preprocessing.');
    }

    const worker = await this.getWorker(language, cachePath);

    const recognizeCall = worker.recognize(preprocessed.buffer, {}, { blocks: true });
    const output = await withTimeout(recognizeCall, timeoutMs, 'OCR recognition');

    if (cancellationToken?.isCancellationRequested) {
      throw new Error('OCR recognition cancelled.');
    }

    const rawLines = extractLinesFromTesseractData(output.data);
    const sortedLines = sortLinesReadingOrder(rawLines);
    const { text, lowConfidenceSpans } = reconstructText(
      sortedLines,
      output.data.text ?? '',
      preserveIndentation,
      lowConfidenceThreshold,
    );

    const avgConf =
      typeof output.data.confidence === 'number'
        ? Math.max(0, Math.min(1, output.data.confidence / 100))
        : 0.5;

    return {
      text,
      confidence: Number(avgConf.toFixed(3)),
      lines: sortedLines,
      lowConfidenceSpans,
      preprocessedInverted: preprocessed.inverted,
      durationMs: Date.now() - start,
    };
  }

  async dispose(): Promise<void> {
    if (this.workerPromise) {
      const worker = await this.workerPromise.catch(() => null);
      this.workerPromise = null;
      if (worker) {
        await worker.terminate();
      }
    }
  }
}

interface TesseractBbox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface TesseractWordLike {
  text?: string;
  confidence?: number;
  bbox?: TesseractBbox;
}

interface TesseractLineLike {
  text?: string;
  confidence?: number;
  bbox?: TesseractBbox;
  words?: TesseractWordLike[];
}

interface TesseractParagraphLike {
  lines?: TesseractLineLike[];
}

interface TesseractBlockLike {
  paragraphs?: TesseractParagraphLike[];
}

function toBoundingBox(b?: TesseractBbox): BoundingBox {
  if (!b) return { x: 0, y: 0, width: 0, height: 0 };
  return {
    x: b.x0,
    y: b.y0,
    width: Math.max(0, b.x1 - b.x0),
    height: Math.max(0, b.y1 - b.y0),
  };
}

function extractLinesFromTesseractData(data: unknown): OcrLine[] {
  const lines: OcrLine[] = [];
  const d = data as { blocks?: TesseractBlockLike[] | null; lines?: TesseractLineLike[] | null };

  const pushLine = (line: TesseractLineLike) => {
    const words: OcrWord[] = (line.words ?? []).map((w) => ({
      text: w.text ?? '',
      confidence: Math.max(0, Math.min(1, (w.confidence ?? 0) / 100)),
      bbox: toBoundingBox(w.bbox),
    }));
    lines.push({
      text: (line.text ?? '').replace(/\r?\n$/, ''),
      confidence: Math.max(0, Math.min(1, (line.confidence ?? 0) / 100)),
      bbox: toBoundingBox(line.bbox),
      words,
    });
  };

  if (Array.isArray(d.blocks)) {
    for (const block of d.blocks) {
      for (const para of block.paragraphs ?? []) {
        for (const line of para.lines ?? []) {
          pushLine(line);
        }
      }
    }
  } else if (Array.isArray(d.lines)) {
    for (const line of d.lines) {
      pushLine(line);
    }
  }

  return lines.filter((l) => l.text.trim().length > 0);
}

export function sortLinesReadingOrder(lines: OcrLine[]): OcrLine[] {
  return [...lines].sort((a, b) => {
    const yDiff = a.bbox.y - b.bbox.y;
    if (Math.abs(yDiff) > 8) return yDiff;
    return a.bbox.x - b.bbox.x;
  });
}

export function reconstructText(
  lines: OcrLine[],
  fallbackText: string,
  preserveIndentation: boolean,
  lowConfidenceThreshold: number,
): { text: string; lowConfidenceSpans: ConfidenceSpan[] } {
  if (lines.length === 0) {
    return { text: fallbackText.trimEnd(), lowConfidenceSpans: [] };
  }

  const minX = Math.min(...lines.map((l) => l.bbox.x));
  const avgCharWidth = estimateCharWidth(lines);
  const outputLines: string[] = [];
  const lowConfidenceSpans: ConfidenceSpan[] = [];
  let cursor = 0;

  for (const line of lines) {
    let prefix = '';
    if (preserveIndentation && avgCharWidth > 0) {
      const indentPx = Math.max(0, line.bbox.x - minX);
      const spaces = Math.round(indentPx / avgCharWidth);
      if (spaces >= 2 && spaces <= 40) {
        prefix = ' '.repeat(spaces);
      }
    }

    const lineText = `${prefix}${line.text}`;
    let wordOffset = cursor + prefix.length;
    for (const word of line.words) {
      const idx = lineText.indexOf(word.text, wordOffset - cursor);
      if (idx >= 0) {
        if (word.confidence < lowConfidenceThreshold) {
          lowConfidenceSpans.push({
            start: cursor + idx,
            end: cursor + idx + word.text.length,
            confidence: Number(word.confidence.toFixed(3)),
          });
        }
        wordOffset = cursor + idx + word.text.length;
      }
    }

    outputLines.push(lineText);
    cursor += lineText.length + 1;
  }

  return {
    text: outputLines.join('\n'),
    lowConfidenceSpans,
  };
}

function estimateCharWidth(lines: OcrLine[]): number {
  let totalWidth = 0;
  let totalChars = 0;
  for (const l of lines) {
    if (l.text.length > 0 && l.bbox.width > 0) {
      totalWidth += l.bbox.width;
      totalChars += l.text.length;
    }
  }
  return totalChars > 0 ? totalWidth / totalChars : 8;
}
