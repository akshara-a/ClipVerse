import {
  BoundingBox,
  CaptureMode,
  ExtractionMethod,
  generateId,
  sha256Hex,
} from '@clipverse/shared';

export interface ExtractionProvenance {
  method: ExtractionMethod;
  providerId: string;
  timestamp: string;
  notes?: string;
}

export interface ConfidenceSpan {
  start: number;
  end: number;
  confidence: number;
}

export interface BaseBlock {
  id: string;
  confidence: number;
  provenance: ExtractionProvenance;
  bounds?: BoundingBox;
  lowConfidenceSpans?: ConfidenceSpan[];
  metadata?: Record<string, unknown>;
}

export interface HeadingBlock extends BaseBlock {
  type: 'heading';
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
}

export interface TextBlock extends BaseBlock {
  type: 'text';
  text: string;
  isParagraph?: boolean;
  isNonSelectableSource?: boolean;
}

export interface CodeBlock extends BaseBlock {
  type: 'code';
  code: string;
  language?: string;
  indentationStyle?: 'spaces' | 'tabs' | 'mixed';
  lineCount: number;
}

export interface ImageBlock extends BaseBlock {
  type: 'image';
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/svg+xml';
  dataBase64: string;
  width?: number;
  height?: number;
  alt?: string;
  isOriginalAsset: boolean;
  svgSource?: string;
  hasTransparency?: boolean;
}

export interface TableCell {
  text: string;
  colSpan?: number;
  rowSpan?: number;
  confidence?: number;
}

export interface TableBlock extends BaseBlock {
  type: 'table';
  headers: string[];
  rows: TableCell[][];
  hasHeaderRow: boolean;
  lowConfidenceCells?: Array<{ row: number; col: number; confidence: number }>;
}

export interface ListItem {
  text: string;
  checked?: boolean;
  children?: ListItem[];
}

export interface ListBlock extends BaseBlock {
  type: 'list';
  ordered: boolean;
  items: ListItem[];
}

export interface DiagramBlock extends BaseBlock {
  type: 'diagram';
  diagramKind: 'mermaid' | 'svg' | 'canvas' | 'chart' | 'architecture' | 'unknown';
  source?: string;
  isApproximateSource?: boolean;
  renderedImageBase64?: string;
  renderedMimeType?: 'image/png' | 'image/svg+xml';
}

export interface LinkBlock extends BaseBlock {
  type: 'link';
  text: string;
  url: string;
}

export interface UnknownBlock extends BaseBlock {
  type: 'unknown';
  rawText?: string;
  rawBase64?: string;
  mimeType?: string;
  reason: string;
}

export type CaptureBlock =
  | HeadingBlock
  | TextBlock
  | CodeBlock
  | ImageBlock
  | TableBlock
  | ListBlock
  | DiagramBlock
  | LinkBlock
  | UnknownBlock;

export type ContentCategory =
  | 'text'
  | 'code'
  | 'table'
  | 'image'
  | 'diagram'
  | 'mixed'
  | 'unknown';

export interface CaptureSourceInfo {
  kind:
    | 'editor'
    | 'markdown-preview'
    | 'terminal'
    | 'output'
    | 'debug-console'
    | 'problems'
    | 'notebook'
    | 'diff-editor'
    | 'webview'
    | 'ai-chat'
    | 'workspace-file'
    | 'screen-region'
    | 'window'
    | 'unknown';
  uri?: string;
  panelName?: string;
  languageId?: string;
  appTitle?: string;
}

export interface SensitiveFindingSummary {
  ruleId: string;
  label: string;
  severity: 'low' | 'medium' | 'high';
  blockId: string;
  maskedPreview: string;
}

export interface CaptureDocument {
  id: string;
  createdAt: string;
  title?: string;
  source?: CaptureSourceInfo;
  captureMode: CaptureMode;
  extractionMethod: ExtractionMethod;
  overallConfidence: number;
  blocks: CaptureBlock[];
  sensitiveFindings?: SensitiveFindingSummary[];
  warnings?: string[];
}

export function createProvenance(
  method: ExtractionMethod,
  providerId: string,
  notes?: string,
): ExtractionProvenance {
  return {
    method,
    providerId,
    timestamp: new Date().toISOString(),
    notes,
  };
}

export function createCaptureDocument(params: {
  captureMode: CaptureMode;
  extractionMethod: ExtractionMethod;
  blocks: CaptureBlock[];
  title?: string;
  source?: CaptureSourceInfo;
  warnings?: string[];
}): CaptureDocument {
  const confidences = params.blocks.map((b) => b.confidence);
  const overallConfidence =
    confidences.length > 0
      ? Number((confidences.reduce((sum, c) => sum + c, 0) / confidences.length).toFixed(3))
      : 0;

  return {
    id: generateId('doc'),
    createdAt: new Date().toISOString(),
    title: params.title,
    source: params.source,
    captureMode: params.captureMode,
    extractionMethod: params.extractionMethod,
    overallConfidence,
    blocks: params.blocks,
    warnings: params.warnings && params.warnings.length > 0 ? params.warnings : undefined,
  };
}

export function detectContentCategory(doc: CaptureDocument): ContentCategory {
  if (doc.blocks.length === 0) return 'unknown';
  const types = new Set(doc.blocks.map((b) => b.type));
  if (types.size === 1) {
    const only = doc.blocks[0]?.type;
    if (only === 'code') return 'code';
    if (only === 'table') return 'table';
    if (only === 'image') return 'image';
    if (only === 'diagram') return 'diagram';
    if (only === 'text' || only === 'heading' || only === 'list' || only === 'link') return 'text';
    return 'unknown';
  }
  const textOnly = [...types].every((t) => t === 'text' || t === 'heading' || t === 'list' || t === 'link');
  return textOnly ? 'text' : 'mixed';
}

export function computeDocumentHash(doc: CaptureDocument): string {
  const canonical = JSON.stringify(
    doc.blocks.map((b) => {
      const { id: _id, provenance: _prov, ...rest } = b;
      return rest;
    }),
  );
  return sha256Hex(canonical);
}

export function summarizeDocument(doc: CaptureDocument): string {
  const counts: Record<string, number> = {};
  for (const block of doc.blocks) {
    counts[block.type] = (counts[block.type] ?? 0) + 1;
  }
  const parts = Object.entries(counts).map(
    ([type, count]) => `${count} ${type}${count === 1 ? '' : 's'}`,
  );
  return parts.length > 0 ? parts.join(' · ') : 'Empty capture';
}

export function reorderBlocks(doc: CaptureDocument, fromIndex: number, toIndex: number): CaptureDocument {
  if (
    fromIndex < 0 ||
    fromIndex >= doc.blocks.length ||
    toIndex < 0 ||
    toIndex >= doc.blocks.length ||
    fromIndex === toIndex
  ) {
    return doc;
  }
  const next = [...doc.blocks];
  const [moved] = next.splice(fromIndex, 1);
  if (moved) {
    next.splice(toIndex, 0, moved);
  }
  return { ...doc, blocks: next };
}

export function removeBlock(doc: CaptureDocument, blockId: string): CaptureDocument {
  const next = doc.blocks.filter((b) => b.id !== blockId);
  return { ...doc, blocks: next };
}
