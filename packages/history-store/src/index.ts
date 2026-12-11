import fs from 'node:fs/promises';
import path from 'node:path';
import {
  CaptureDocument,
  computeDocumentHash,
  ContentCategory,
  detectContentCategory,
  summarizeDocument,
} from '@clipverse/content-model';
import { renderPlainText } from '@clipverse/export-engine';
import { ExtractionMethod, generateId } from '@clipverse/shared';

export interface HistoryEntry {
  id: string;
  contentHash: string;
  capturedAt: string;
  title: string;
  category: ContentCategory;
  extractionMethod: ExtractionMethod;
  confidence: number;
  preview: string;
  summary: string;
  favorite: boolean;
  document: CaptureDocument;
}

export interface HistoryStoreOptions {
  storageFilePath: string;
  enabled?: boolean;
  maxEntries?: number;
  retentionDays?: number;
}

export class HistoryStore {
  private entries: HistoryEntry[] = [];
  private loaded = false;

  constructor(private options: HistoryStoreOptions) {}

  updateOptions(next: Partial<HistoryStoreOptions>): void {
    this.options = { ...this.options, ...next };
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    try {
      const raw = await fs.readFile(this.options.storageFilePath, 'utf8');
      const parsed = JSON.parse(raw) as HistoryEntry[];
      if (Array.isArray(parsed)) {
        this.entries = parsed;
      }
    } catch {
      this.entries = [];
    }
    this.loaded = true;
    await this.pruneExpired();
  }

  private async persist(): Promise<void> {
    await fs.mkdir(path.dirname(this.options.storageFilePath), { recursive: true });
    await fs.writeFile(this.options.storageFilePath, JSON.stringify(this.entries, null, 2), 'utf8');
  }

  async add(
    doc: CaptureDocument,
    opts: { allowSensitiveSave?: boolean } = {},
  ): Promise<{ saved: boolean; entry?: HistoryEntry; reason?: string }> {
    if (this.options.enabled === false) {
      return { saved: false, reason: 'History is disabled.' };
    }
    if (doc.sensitiveFindings && doc.sensitiveFindings.length > 0 && !opts.allowSensitiveSave) {
      return { saved: false, reason: 'Sensitive content excluded from persistent history by default.' };
    }

    await this.load();
    const contentHash = computeDocumentHash(doc);
    const existingIdx = this.entries.findIndex((e) => e.contentHash === contentHash);

    const plainPreview = renderPlainText(doc).replace(/\s+/g, ' ').trim().slice(0, 180);
    const entry: HistoryEntry = {
      id: existingIdx >= 0 ? this.entries[existingIdx]!.id : generateId('hist'),
      contentHash,
      capturedAt: new Date().toISOString(),
      title: doc.title ?? (plainPreview.slice(0, 48) || `Capture (${doc.captureMode})`),
      category: detectContentCategory(doc),
      extractionMethod: doc.extractionMethod,
      confidence: doc.overallConfidence,
      preview: plainPreview || summarizeDocument(doc),
      summary: summarizeDocument(doc),
      favorite: existingIdx >= 0 ? this.entries[existingIdx]!.favorite : false,
      document: doc,
    };

    if (existingIdx >= 0) {
      this.entries.splice(existingIdx, 1);
    }
    this.entries.unshift(entry);

    const maxEntries = this.options.maxEntries ?? 100;
    if (this.entries.length > maxEntries) {
      // Preserve favorites when trimming non-favorites
      const favorites = this.entries.filter((e) => e.favorite);
      const nonFavorites = this.entries.filter((e) => !e.favorite);
      const allowedNonFav = Math.max(0, maxEntries - favorites.length);
      this.entries = [...favorites, ...nonFavorites.slice(0, allowedNonFav)].sort(
        (a, b) => new Date(b.capturedAt).getTime() - new Date(a.capturedAt).getTime(),
      );
    }

    await this.persist();
    return { saved: true, entry };
  }

  async list(filter?: {
    query?: string;
    category?: ContentCategory;
    favoritesOnly?: boolean;
  }): Promise<HistoryEntry[]> {
    await this.load();
    let result = [...this.entries];

    if (filter?.favoritesOnly) {
      result = result.filter((e) => e.favorite);
    }
    if (filter?.category) {
      result = result.filter((e) => e.category === filter.category);
    }
    if (filter?.query && filter.query.trim().length > 0) {
      const q = filter.query.trim().toLowerCase();
      result = result.filter(
        (e) =>
          e.title.toLowerCase().includes(q) ||
          e.preview.toLowerCase().includes(q) ||
          e.category.toLowerCase().includes(q),
      );
    }
    return result;
  }

  async getById(id: string): Promise<HistoryEntry | undefined> {
    await this.load();
    return this.entries.find((e) => e.id === id);
  }

  async toggleFavorite(id: string): Promise<HistoryEntry | undefined> {
    await this.load();
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) return undefined;
    entry.favorite = !entry.favorite;
    await this.persist();
    return entry;
  }

  async delete(id: string): Promise<boolean> {
    await this.load();
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.id !== id);
    if (this.entries.length !== before) {
      await this.persist();
      return true;
    }
    return false;
  }

  async clearAll(): Promise<void> {
    this.entries = [];
    this.loaded = true;
    await this.persist();
  }

  async pruneExpired(): Promise<number> {
    const days = this.options.retentionDays ?? 30;
    if (days <= 0) return 0;
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const before = this.entries.length;
    this.entries = this.entries.filter(
      (e) => e.favorite || new Date(e.capturedAt).getTime() >= cutoff,
    );
    const removed = before - this.entries.length;
    if (removed > 0) {
      await this.persist();
    }
    return removed;
  }
}
