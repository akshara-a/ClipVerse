import {
  createProvenance,
  TableBlock,
  TableCell,
} from '@clipverse/content-model';
import { OcrLine } from '@clipverse/ocr-engine';
import { ExtractionMethod, generateId } from '@clipverse/shared';

export interface TableDetectionResult {
  table: TableBlock | null;
  confidence: number;
  reason?: string;
}

export function parseMarkdownTable(
  markdown: string,
  method: ExtractionMethod = 'vscode-api',
  providerId = 'table-engine',
): TableBlock | null {
  const lines = markdown
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) return null;

  const pipeLines = lines.filter((l) => l.includes('|'));
  if (pipeLines.length < 2) return null;

  const splitRow = (line: string): string[] => {
    let trimmed = line.trim();
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
    return trimmed.split('|').map((cell) => cell.trim());
  };

  const isSeparatorRow = (line: string): boolean => {
    const cells = splitRow(line);
    return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
  };

  const sepIdx = pipeLines.findIndex(isSeparatorRow);
  if (sepIdx !== 1) return null;

  const headers = splitRow(pipeLines[0]!);
  const colCount = headers.length;
  if (colCount === 0) return null;

  const rows: TableCell[][] = [];
  for (let i = 2; i < pipeLines.length; i++) {
    const rawCells = splitRow(pipeLines[i]!);
    const normalized: TableCell[] = [];
    for (let c = 0; c < colCount; c++) {
      normalized.push({ text: rawCells[c] ?? '', confidence: 1 });
    }
    rows.push(normalized);
  }

  return {
    id: generateId('tbl'),
    type: 'table',
    headers,
    rows,
    hasHeaderRow: true,
    confidence: 0.98,
    provenance: createProvenance(method, providerId),
  };
}

export function parseDelimitedTable(
  input: string,
  delimiter?: '\t' | ',',
  method: ExtractionMethod = 'vscode-api',
  providerId = 'table-engine',
): TableBlock | null {
  const lines = input
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);

  if (lines.length < 2) return null;

  const sep = delimiter ?? (lines[0]!.includes('\t') ? '\t' : ',');
  const parsedRows = lines.map((line) => parseDelimitedLine(line, sep));
  const maxCols = Math.max(...parsedRows.map((r) => r.length));
  if (maxCols < 2) return null;

  const consistentCols = parsedRows.filter((r) => r.length === maxCols).length;
  if (consistentCols / parsedRows.length < 0.7) return null;

  const headers = parsedRows[0]!.map((h, i) => h || `Column ${i + 1}`);
  const rows: TableCell[][] = parsedRows.slice(1).map((r) =>
    Array.from({ length: maxCols }, (_, i) => ({
      text: r[i] ?? '',
      confidence: 0.95,
    })),
  );

  return {
    id: generateId('tbl'),
    type: 'table',
    headers,
    rows,
    hasHeaderRow: true,
    confidence: 0.92,
    provenance: createProvenance(method, providerId),
  };
}

function parseDelimitedLine(line: string, sep: string): string[] {
  if (sep === '\t') {
    return line.split('\t').map((s) => s.trim());
  }
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === sep && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

export function extractTableFromOcrLines(
  lines: OcrLine[],
  lowConfidenceThreshold = 0.72,
): TableDetectionResult {
  if (lines.length < 2) {
    return { table: null, confidence: 0, reason: 'Not enough rows for table detection.' };
  }

  // Group words into horizontal row bands
  const sorted = [...lines].sort((a, b) => a.bbox.y - b.bbox.y);
  const allWords = sorted.flatMap((l) => l.words);
  if (allWords.length < 4) {
    return { table: null, confidence: 0, reason: 'Not enough cells detected in OCR output.' };
  }

  // Cluster column X centers
  const xCenters = allWords.map((w) => w.bbox.x).sort((a, b) => a - b);
  const colStarts: number[] = [];
  const colGapThreshold = 28;

  for (const x of xCenters) {
    const existing = colStarts.find((c) => Math.abs(c - x) <= colGapThreshold);
    if (existing === undefined) {
      colStarts.push(x);
    }
  }
  colStarts.sort((a, b) => a - b);

  if (colStarts.length < 2) {
    return { table: null, confidence: 0, reason: 'Could not detect at least 2 distinct columns.' };
  }

  const gridRows: TableCell[][] = [];
  const lowConfidenceCells: Array<{ row: number; col: number; confidence: number }> = [];

  sorted.forEach((line, rowIdx) => {
    const rowCells: TableCell[] = Array.from({ length: colStarts.length }, () => ({
      text: '',
      confidence: 1,
    }));

    const cellBuckets: Array<{ texts: string[]; confs: number[] }> = Array.from(
      { length: colStarts.length },
      () => ({ texts: [], confs: [] }),
    );

    for (const word of line.words) {
      let bestCol = 0;
      let bestDist = Infinity;
      for (let c = 0; c < colStarts.length; c++) {
        const dist = Math.abs(word.bbox.x - colStarts[c]!);
        if (dist < bestDist) {
          bestDist = dist;
          bestCol = c;
        }
      }
      cellBuckets[bestCol]!.texts.push(word.text);
      cellBuckets[bestCol]!.confs.push(word.confidence);
    }

    for (let c = 0; c < colStarts.length; c++) {
      const bucket = cellBuckets[c]!;
      const text = bucket.texts.join(' ').trim();
      const conf =
        bucket.confs.length > 0
          ? bucket.confs.reduce((s, v) => s + v, 0) / bucket.confs.length
          : 1;
      rowCells[c] = { text, confidence: Number(conf.toFixed(3)) };
      if (rowIdx > 0 && text.length > 0 && conf < lowConfidenceThreshold) {
        lowConfidenceCells.push({ row: rowIdx - 1, col: c, confidence: Number(conf.toFixed(3)) });
      }
    }

    gridRows.push(rowCells);
  });

  const headers = gridRows[0]!.map((c, idx) => c.text || `Column ${idx + 1}`);
  const dataRows = gridRows.slice(1);
  const avgConfidence =
    dataRows.flat().reduce((s, c) => s + (c.confidence ?? 0.5), 0) /
    Math.max(1, dataRows.flat().length);

  return {
    confidence: Number(avgConfidence.toFixed(3)),
    table: {
      id: generateId('tbl'),
      type: 'table',
      headers,
      rows: dataRows,
      hasHeaderRow: true,
      lowConfidenceCells: lowConfidenceCells.length > 0 ? lowConfidenceCells : undefined,
      confidence: Number(avgConfidence.toFixed(3)),
      provenance: createProvenance('ocr', 'table-engine-ocr'),
    },
  };
}

export function tableToMarkdown(table: TableBlock): string {
  const escapePipe = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const headerLine = `| ${table.headers.map(escapePipe).join(' | ')} |`;
  const sepLine = `| ${table.headers.map(() => '---').join(' | ')} |`;
  const bodyLines = table.rows.map(
    (row) => `| ${row.map((cell) => escapePipe(cell.text)).join(' | ')} |`,
  );
  return [headerLine, sepLine, ...bodyLines].join('\n');
}

export function tableToDelimited(table: TableBlock, delimiter: ',' | '\t'): string {
  const escapeCell = (s: string): string => {
    if (delimiter === '\t') {
      return s.replace(/\t/g, ' ').replace(/\r?\n/g, ' ');
    }
    if (/[",\r\n]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const header = table.headers.map(escapeCell).join(delimiter);
  const rows = table.rows.map((r) => r.map((c) => escapeCell(c.text)).join(delimiter));
  return [header, ...rows].join('\n');
}

export function tableToJson(table: TableBlock): string {
  const objects = table.rows.map((row) => {
    const obj: Record<string, string> = {};
    table.headers.forEach((h, idx) => {
      obj[h || `col_${idx + 1}`] = row[idx]?.text ?? '';
    });
    return obj;
  });
  return JSON.stringify(objects, null, 2);
}

export function tableToHtml(table: TableBlock): string {
  const esc = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const thead = `<thead><tr>${table.headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>`;
  const tbody = `<tbody>${table.rows
    .map((r) => `<tr>${r.map((c) => `<td>${esc(c.text)}</td>`).join('')}</tr>`)
    .join('')}</tbody>`;
  return `<table>\n  ${thead}\n  ${tbody}\n</table>`;
}
