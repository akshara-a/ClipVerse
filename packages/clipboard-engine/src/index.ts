import { CaptureDocument, detectContentCategory } from '@clipverse/content-model';
import {
  exportDocument,
  renderHtml,
  renderMarkdown,
  renderPlainText,
  renderRtf,
} from '@clipverse/export-engine';
import { PlatformAdapter } from '@clipverse/platform-adapters';

export type ClipboardCopyMode =
  | 'auto'
  | 'plain'
  | 'markdown'
  | 'html'
  | 'image'
  | 'json'
  | 'csv'
  | 'tsv';

export interface ClipboardCopyResult {
  formatsWritten: string[];
  degraded: boolean;
  warnings: string[];
}

export interface PlainTextClipboardWriter {
  writeText(text: string): Promise<void>;
}

export class RichClipboardEngine {
  constructor(
    private readonly platformAdapter: PlatformAdapter,
    private readonly vscodePlainWriter?: PlainTextClipboardWriter,
  ) {}

  async copyDocument(
    doc: CaptureDocument,
    mode: ClipboardCopyMode = 'auto',
  ): Promise<ClipboardCopyResult> {
    const warnings: string[] = [];
    const category = detectContentCategory(doc);

    if (mode === 'image' || (mode === 'auto' && category === 'image')) {
      try {
        const png = await exportDocument(doc, 'png');
        await this.platformAdapter.writeImageToClipboard(png.data);
        return { formatsWritten: ['image/png'], degraded: false, warnings };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        warnings.push(`Image clipboard failed (${msg}); falling back to text representation.`);
      }
    }

    if (mode === 'markdown') {
      const md = renderMarkdown(doc).markdown;
      await this.writePlain(md);
      return { formatsWritten: ['text/plain (markdown)'], degraded: false, warnings };
    }

    if (mode === 'json' || mode === 'csv' || mode === 'tsv') {
      const out = await exportDocument(doc, mode);
      const text = out.textPreview ?? out.data.toString('utf8');
      await this.writePlain(text);
      return { formatsWritten: [`text/plain (${mode})`], degraded: false, warnings };
    }

    if (mode === 'plain') {
      const plain = renderPlainText(doc);
      await this.writePlain(plain);
      return { formatsWritten: ['text/plain'], degraded: false, warnings };
    }

    // Rich multi-representation copy (plain + HTML + RTF)
    const plainText = category === 'code' ? renderPlainText(doc) : renderMarkdown(doc).markdown;
    const html = renderHtml(doc);
    const rtf = renderRtf(doc);

    const caps = await this.platformAdapter.getCapabilities();
    if (caps.richClipboard && (mode === 'html' || mode === 'auto')) {
      try {
        await this.platformAdapter.writeRichToClipboard({ plainText, html, rtf });
        return {
          formatsWritten: ['text/plain', 'text/html', 'text/rtf'],
          degraded: false,
          warnings,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        warnings.push(`Rich clipboard failed (${msg}); degraded to plain text.`);
      }
    }

    await this.writePlain(plainText);
    return {
      formatsWritten: ['text/plain'],
      degraded: mode === 'html',
      warnings,
    };
  }

  private async writePlain(text: string): Promise<void> {
    if (this.vscodePlainWriter) {
      await this.vscodePlainWriter.writeText(text);
      return;
    }
    await this.platformAdapter.writeRichToClipboard({ plainText: text });
  }
}
