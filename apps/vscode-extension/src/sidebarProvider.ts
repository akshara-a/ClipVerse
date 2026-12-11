import * as vscode from 'vscode';
import {
  CaptureDocument,
  removeBlock,
  reorderBlocks,
  summarizeDocument,
} from '@clipverse/content-model';
import { HistoryEntry } from '@clipverse/history-store';
import { PlatformCapabilities } from '@clipverse/platform-adapters';
import { renderMarkdown, renderPlainText } from '@clipverse/export-engine';

export interface SidebarCallbacks {
  onRunCommand: (commandId: string) => Promise<void>;
  onCopyPreview: (format: 'auto' | 'markdown' | 'plain' | 'html' | 'image' | 'json' | 'csv') => Promise<void>;
  onExportPreview: () => Promise<void>;
  onUpdateDocument: (doc: CaptureDocument) => void;
  onRedactPreview: () => Promise<void>;
  onSelectHistory: (id: string) => Promise<void>;
  onToggleFavorite: (id: string) => Promise<void>;
  onDeleteHistory: (id: string) => Promise<void>;
  onSearchHistory: (query: string, favoritesOnly: boolean) => Promise<void>;
  onRefreshDiagnostics: () => Promise<void>;
}

export class ClipVerseSidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'clipverse.sidebar';
  private view?: vscode.WebviewView;

  private currentDoc: CaptureDocument | null = null;
  private historyEntries: HistoryEntry[] = [];
  private capabilities: PlatformCapabilities | null = null;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly callbacks: SidebarCallbacks,
  ) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    webviewView.webview.html = this.getHtml(webviewView.webview);

    webviewView.webview.onDidReceiveMessage(async (msg: { type: string; [key: string]: unknown }) => {
      switch (msg.type) {
        case 'ready':
          this.postState();
          break;
        case 'command':
          await this.callbacks.onRunCommand(String(msg.commandId));
          break;
        case 'copy':
          await this.callbacks.onCopyPreview(
            (msg.format as 'auto' | 'markdown' | 'plain' | 'html' | 'image' | 'json' | 'csv') ?? 'auto',
          );
          break;
        case 'export':
          await this.callbacks.onExportPreview();
          break;
        case 'redact':
          await this.callbacks.onRedactPreview();
          break;
        case 'updateBlockText': {
          if (!this.currentDoc) return;
          const blockId = String(msg.blockId);
          const value = String(msg.value);
          const updatedBlocks = this.currentDoc.blocks.map((b) => {
            if (b.id !== blockId) return b;
            if (b.type === 'text' || b.type === 'heading') return { ...b, text: value };
            if (b.type === 'code') return { ...b, code: value, lineCount: value.split(/\r?\n/).length };
            if (b.type === 'diagram') return { ...b, source: value };
            return b;
          });
          this.currentDoc = { ...this.currentDoc, blocks: updatedBlocks };
          this.callbacks.onUpdateDocument(this.currentDoc);
          this.postState();
          break;
        }
        case 'updateTableCell': {
          if (!this.currentDoc) return;
          const blockId = String(msg.blockId);
          const row = Number(msg.row);
          const col = Number(msg.col);
          const value = String(msg.value);
          const updatedBlocks = this.currentDoc.blocks.map((b) => {
            if (b.id !== blockId || b.type !== 'table') return b;
            const nextRows = b.rows.map((r, rIdx) =>
              rIdx === row ? r.map((c, cIdx) => (cIdx === col ? { ...c, text: value } : c)) : r,
            );
            return { ...b, rows: nextRows };
          });
          this.currentDoc = { ...this.currentDoc, blocks: updatedBlocks };
          this.callbacks.onUpdateDocument(this.currentDoc);
          break;
        }
        case 'moveBlock': {
          if (!this.currentDoc) return;
          const from = Number(msg.from);
          const to = Number(msg.to);
          this.currentDoc = reorderBlocks(this.currentDoc, from, to);
          this.callbacks.onUpdateDocument(this.currentDoc);
          this.postState();
          break;
        }
        case 'removeBlock': {
          if (!this.currentDoc) return;
          this.currentDoc = removeBlock(this.currentDoc, String(msg.blockId));
          this.callbacks.onUpdateDocument(this.currentDoc);
          this.postState();
          break;
        }
        case 'selectHistory':
          await this.callbacks.onSelectHistory(String(msg.id));
          break;
        case 'toggleFavorite':
          await this.callbacks.onToggleFavorite(String(msg.id));
          break;
        case 'deleteHistory':
          await this.callbacks.onDeleteHistory(String(msg.id));
          break;
        case 'searchHistory':
          await this.callbacks.onSearchHistory(String(msg.query ?? ''), Boolean(msg.favoritesOnly));
          break;
        case 'refreshDiagnostics':
          await this.callbacks.onRefreshDiagnostics();
          break;
      }
    });
  }

  setCurrentDocument(doc: CaptureDocument | null): void {
    this.currentDoc = doc;
    this.postState();
  }

  setHistory(entries: HistoryEntry[]): void {
    this.historyEntries = entries;
    this.postState();
  }

  setCapabilities(caps: PlatformCapabilities): void {
    this.capabilities = caps;
    this.postState();
  }

  private postState(): void {
    if (!this.view) return;
    const previewSummary = this.currentDoc ? summarizeDocument(this.currentDoc) : null;
    const markdownPreview = this.currentDoc ? renderMarkdown(this.currentDoc).markdown : '';
    const plainPreview = this.currentDoc ? renderPlainText(this.currentDoc) : '';

    void this.view.webview.postMessage({
      type: 'state',
      currentDoc: this.currentDoc,
      previewSummary,
      markdownPreview,
      plainPreview,
      history: this.historyEntries.map((h) => ({
        id: h.id,
        title: h.title,
        category: h.category,
        extractionMethod: h.extractionMethod,
        capturedAt: h.capturedAt,
        preview: h.preview,
        summary: h.summary,
        favorite: h.favorite,
      })),
      capabilities: this.capabilities,
    });
  }

  private getHtml(webview: vscode.Webview): string {
    const nonce = getNonce();
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>ClipVerse</title>
<style>
  :root {
    --cv-radius: 8px;
    --cv-radius-sm: 6px;
    --cv-gap: 8px;
    --cv-border: color-mix(in srgb, var(--vscode-panel-border) 75%, transparent);
    --cv-surface: color-mix(in srgb, var(--vscode-editor-background) 85%, var(--vscode-sideBar-background));
    --cv-surface-hover: var(--vscode-list-hoverBackground);
  }
  * { box-sizing: border-box; }
  body {
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background);
    margin: 0;
    padding: 12px;
    line-height: 1.45;
  }
  .brand-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 10px;
  }
  .brand-left {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .brand-logo {
    width: 24px;
    height: 24px;
    border-radius: 6px;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .brand-name {
    font-weight: 700;
    font-size: 13px;
    letter-spacing: -0.01em;
  }
  .brand-tag {
    font-size: 10px;
    color: var(--vscode-descriptionForeground);
  }
  .pill-btn {
    background: var(--cv-surface);
    border: 1px solid var(--cv-border);
    color: var(--vscode-foreground);
    border-radius: 999px;
    padding: 3px 9px;
    font-size: 11px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    transition: background 0.15s ease, border-color 0.15s ease;
  }
  .pill-btn:hover {
    background: var(--cv-surface-hover);
    border-color: var(--vscode-focusBorder);
  }
  .section {
    margin-bottom: 16px;
  }
  .section-header {
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--vscode-descriptionForeground);
    margin-bottom: 8px;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .hero-btn {
    width: 100%;
    padding: 9px 12px;
    border: none;
    border-radius: var(--cv-radius);
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    cursor: pointer;
    font-weight: 600;
    font-size: 12.5px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 8px;
    transition: transform 0.1s ease, background 0.15s ease;
  }
  .hero-btn:hover { background: var(--vscode-button-hoverBackground); }
  .hero-btn:active { transform: scale(0.99); }
  .hero-left {
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }
  .kbd {
    font-size: 10px;
    padding: 2px 6px;
    border-radius: 4px;
    background: color-mix(in srgb, var(--vscode-button-foreground) 16%, transparent);
    font-family: var(--vscode-editor-font-family);
    font-weight: 500;
  }
  .action-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
  }
  .tile-btn {
    padding: 7px 9px;
    border: 1px solid var(--cv-border);
    border-radius: var(--cv-radius-sm);
    background: var(--cv-surface);
    color: var(--vscode-foreground);
    cursor: pointer;
    font-size: 11.5px;
    font-weight: 500;
    display: flex;
    align-items: center;
    gap: 6px;
    text-align: left;
    transition: background 0.15s ease, border-color 0.15s ease, transform 0.1s ease;
  }
  .tile-btn:hover {
    background: var(--cv-surface-hover);
    border-color: var(--vscode-focusBorder);
  }
  .tile-btn:active { transform: scale(0.98); }
  .tile-btn svg { opacity: 0.85; flex-shrink: 0; }
  .empty-state {
    border: 1px dashed var(--cv-border);
    border-radius: var(--cv-radius);
    padding: 16px 12px;
    text-align: center;
    color: var(--vscode-descriptionForeground);
    font-size: 12px;
    background: var(--cv-surface);
  }
  .card {
    background: var(--vscode-editor-background);
    border: 1px solid var(--cv-border);
    border-radius: var(--cv-radius);
    padding: 10px;
    margin-bottom: 8px;
  }
  .card-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 6px;
  }
  .badge-row {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    margin-bottom: 8px;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 10px;
    font-weight: 600;
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
  }
  .badge-subtle {
    background: var(--cv-surface);
    color: var(--vscode-descriptionForeground);
    border: 1px solid var(--cv-border);
  }
  .warn-banner {
    background: var(--vscode-inputValidation-warningBackground);
    border: 1px solid var(--vscode-inputValidation-warningBorder);
    padding: 8px 10px;
    border-radius: var(--cv-radius-sm);
    margin-bottom: 8px;
    font-size: 11.5px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  textarea, input[type="text"], select {
    width: 100%;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, var(--cv-border));
    border-radius: var(--cv-radius-sm);
    padding: 6px 8px;
    font-family: var(--vscode-editor-font-family);
    font-size: 12px;
    outline: none;
    transition: border-color 0.15s ease;
  }
  textarea:focus, input[type="text"]:focus, select:focus {
    border-color: var(--vscode-focusBorder);
  }
  textarea { min-height: 78px; resize: vertical; line-height: 1.45; }
  .table-wrap {
    overflow-x: auto;
    border: 1px solid var(--cv-border);
    border-radius: var(--cv-radius-sm);
  }
  table.preview-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 11.5px;
  }
  table.preview-table th {
    background: var(--cv-surface);
    font-weight: 600;
    text-align: left;
    padding: 5px 7px;
    border-bottom: 1px solid var(--cv-border);
    border-right: 1px solid var(--cv-border);
  }
  table.preview-table td {
    border-bottom: 1px solid var(--cv-border);
    border-right: 1px solid var(--cv-border);
    padding: 2px 4px;
  }
  table.preview-table tr:last-child td { border-bottom: none; }
  table.preview-table th:last-child, table.preview-table td:last-child { border-right: none; }
  table.preview-table td input {
    border: none;
    background: transparent;
    color: inherit;
    width: 100%;
    padding: 3px 4px;
    font-size: 11.5px;
  }
  .row-actions {
    display: flex;
    gap: 6px;
    margin-top: 8px;
    align-items: center;
  }
  .btn-sm-primary {
    padding: 6px 12px;
    border: none;
    border-radius: var(--cv-radius-sm);
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    cursor: pointer;
    font-weight: 600;
    font-size: 12px;
  }
  .btn-sm-primary:hover { background: var(--vscode-button-hoverBackground); }
  .btn-sm-secondary {
    padding: 6px 10px;
    border: 1px solid var(--cv-border);
    border-radius: var(--cv-radius-sm);
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
    cursor: pointer;
    font-size: 12px;
  }
  .btn-sm-secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
  .search-bar {
    display: flex;
    gap: 6px;
    margin-bottom: 8px;
    align-items: center;
  }
  .fav-toggle {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 5px 8px;
    border-radius: var(--cv-radius-sm);
    border: 1px solid var(--cv-border);
    background: var(--cv-surface);
    font-size: 11px;
    cursor: pointer;
    user-select: none;
  }
  .history-item {
    padding: 8px 10px;
    border-radius: var(--cv-radius-sm);
    border: 1px solid var(--cv-border);
    background: var(--cv-surface);
    cursor: pointer;
    margin-bottom: 6px;
    transition: background 0.15s ease, border-color 0.15s ease;
  }
  .history-item:hover {
    background: var(--cv-surface-hover);
    border-color: var(--vscode-focusBorder);
  }
  .history-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
  }
  .history-title {
    font-size: 12px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .history-meta {
    font-size: 10.5px;
    color: var(--vscode-descriptionForeground);
    display: flex;
    justify-content: space-between;
    margin-top: 3px;
  }
  .icon-btn {
    background: transparent;
    border: none;
    color: var(--vscode-foreground);
    cursor: pointer;
    padding: 2px 5px;
    border-radius: 4px;
    font-size: 12px;
    opacity: 0.72;
  }
  .icon-btn:hover { opacity: 1; background: var(--cv-surface-hover); }
  .diag-card {
    background: var(--cv-surface);
    border: 1px solid var(--cv-border);
    border-radius: var(--cv-radius);
    padding: 8px 10px;
  }
  .cap-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 11.5px;
    padding: 4px 0;
    border-bottom: 1px solid color-mix(in srgb, var(--cv-border) 50%, transparent);
  }
  .cap-row:last-child { border-bottom: none; }
  .status-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    display: inline-block;
    margin-right: 5px;
    background: #3fb950;
  }
  .status-dot.fallback { background: #d29922; }
  .tabs {
    display: grid;
    grid-template-columns: 1fr 1fr 1fr;
    gap: 3px;
    padding: 3px;
    background: var(--cv-surface);
    border: 1px solid var(--cv-border);
    border-radius: var(--cv-radius);
    margin-bottom: 12px;
  }
  .tab-btn {
    border: none;
    background: transparent;
    color: var(--vscode-descriptionForeground);
    padding: 5px 6px;
    border-radius: 5px;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.15s ease;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
  }
  .tab-btn:hover { color: var(--vscode-foreground); }
  .tab-btn.active {
    background: var(--vscode-editor-background);
    color: var(--vscode-foreground);
    box-shadow: 0 1px 3px rgba(0,0,0,0.18);
  }
  .tab-count {
    font-size: 10px;
    padding: 0 5px;
    border-radius: 999px;
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
  }
  .tab-panel { display: none; }
  .tab-panel.active { display: block; animation: cvFadeIn 0.15s ease; }
  @keyframes cvFadeIn { from { opacity: 0; transform: translateY(2px); } to { opacity: 1; transform: translateY(0); } }
  .shortcut-row { display: flex; justify-content: space-between; align-items: center; font-size: 11.5px; padding: 4px 0; }
  .shortcut-kbd {
    font-family: var(--vscode-editor-font-family);
    font-size: 10.5px;
    padding: 2px 6px;
    border-radius: 4px;
    border: 1px solid var(--cv-border);
    background: var(--vscode-editor-background);
  }
  .card-meta { font-size: 10.5px; color: var(--vscode-descriptionForeground); margin-left: 6px; }
  img.preview-img {
    max-width: 100%;
    max-height: 180px;
    border-radius: var(--cv-radius-sm);
    border: 1px solid var(--cv-border);
    display: block;
  }
</style>
</head>
<body>
  <div class="brand-header">
    <div class="brand-left">
      <div class="brand-logo">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
          <rect x="4" y="4" width="12" height="12" rx="2"/>
          <path d="M9 9H19C19.6 9 20 9.4 20 10V19C20 19.6 19.6 20 19 20H10C9.4 20 9 19.6 9 19V9Z"/>
        </svg>
      </div>
      <div>
        <div class="brand-name">ClipVerse</div>
        <div class="brand-tag">If you can see it, you can copy it.</div>
      </div>
    </div>
    <button class="pill-btn" id="btn-demo" title="Open Demo Fixture">Fixture</button>
  </div>

  <div class="tabs">
    <button class="tab-btn active" data-tab="capture">Capture</button>
    <button class="tab-btn" data-tab="history">History <span class="tab-count" id="history-count">0</span></button>
    <button class="tab-btn" data-tab="status">Status</button>
  </div>

  <div class="tab-panel active" id="panel-capture">
  <div class="section">
    <div class="section-header">
      <span>Quick Capture</span>
    </div>
    <button class="hero-btn" id="btn-smart-copy">
      <span class="hero-left">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>
        Smart Copy
      </span>
      <span class="kbd">Ctrl+Alt+Shift+C</span>
    </button>
    <div class="action-grid">
      <button class="tile-btn" data-cmd="clipverse.captureRegion">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 8V4h4M16 4h4v4M4 16v4h4M16 20h4v-4"/></svg>
        Capture Region
      </button>
      <button class="tile-btn" data-cmd="clipverse.captureActivePanel">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/></svg>
        Capture Panel
      </button>
      <button class="tile-btn" data-cmd="clipverse.extractText">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7V4h16v3M9 20h6M12 4v16"/></svg>
        Extract Text
      </button>
      <button class="tile-btn" data-cmd="clipverse.extractTable">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18"/></svg>
        Extract Table
      </button>
      <button class="tile-btn" data-cmd="clipverse.copyAsImage">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>
        Copy Image
      </button>
      <button class="tile-btn" data-cmd="clipverse.captureScrollable">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v18M7 8l5-5 5 5M7 16l5 5 5-5"/></svg>
        Scroll Capture
      </button>
    </div>
  </div>

  <div class="section">
    <div class="section-header">
      <span>Capture Preview</span>
      <span id="preview-meta"></span>
    </div>
    <div id="preview-container">
      <div class="empty-state">
        Press <strong>Ctrl+Alt+Shift+S</strong> to capture any text or table on screen, or <strong>Ctrl+Alt+Shift+C</strong> for Smart Copy.
      </div>
    </div>
  </div>
  </div>

  <div class="tab-panel" id="panel-history">
  <div class="section">
    <div class="section-header">
      <span>Recent Captures</span>
      <button class="icon-btn" id="btn-clear-history" title="Clear History">Clear</button>
    </div>
    <div class="search-bar">
      <input type="text" id="history-search" placeholder="Search captures..." />
      <label class="fav-toggle" title="Show favorites only">
        <input type="checkbox" id="history-fav-only" style="margin:0;" /> ★
      </label>
    </div>
    <div id="history-list"></div>
  </div>
  </div>

  <div class="tab-panel" id="panel-status">
  <div class="section" style="margin-bottom:0;">
    <div class="section-header">
      <span>Capability Diagnostics</span>
      <button class="icon-btn" id="btn-refresh-diag">Refresh</button>
    </div>
    <div class="diag-card" id="diagnostics-list"></div>
  </div>

  <div class="section" style="margin-top:12px; margin-bottom:0;">
    <div class="section-header"><span>Keyboard Shortcuts</span></div>
    <div class="diag-card">
      <div class="shortcut-row"><span>Capture Region</span><span class="shortcut-kbd">Ctrl+Shift+Alt+S</span></div>
      <div class="shortcut-row"><span>Smart Copy</span><span class="shortcut-kbd">Ctrl+Shift+Alt+C</span></div>
      <div class="shortcut-row"><span>Extract Text</span><span class="shortcut-kbd">Ctrl+Shift+Alt+T</span></div>
      <div class="shortcut-row"><span>Open Sidebar</span><span class="shortcut-kbd">Ctrl+Shift+Alt+H</span></div>
    </div>
  </div>
  </div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();

  function switchTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-tab') === tabName);
    });
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === 'panel-' + tabName);
    });
  }
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
  });

  document.getElementById('btn-smart-copy').addEventListener('click', () => {
    vscode.postMessage({ type: 'command', commandId: 'clipverse.smartCopy' });
  });
  document.getElementById('btn-demo').addEventListener('click', () => {
    vscode.postMessage({ type: 'command', commandId: 'clipverse.openDemoWebview' });
  });
  document.getElementById('btn-clear-history').addEventListener('click', () => {
    vscode.postMessage({ type: 'command', commandId: 'clipverse.clearHistory' });
  });
  document.getElementById('btn-refresh-diag').addEventListener('click', () => {
    vscode.postMessage({ type: 'refreshDiagnostics' });
  });

  document.querySelectorAll('[data-cmd]').forEach((btn) => {
    btn.addEventListener('click', () => {
      vscode.postMessage({ type: 'command', commandId: btn.getAttribute('data-cmd') });
    });
  });

  const searchInput = document.getElementById('history-search');
  const favCheckbox = document.getElementById('history-fav-only');
  let searchTimer;
  const triggerSearch = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      vscode.postMessage({
        type: 'searchHistory',
        query: searchInput.value,
        favoritesOnly: favCheckbox.checked,
      });
    }, 180);
  };
  searchInput.addEventListener('input', triggerSearch);
  favCheckbox.addEventListener('change', triggerSearch);

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg.type === 'state') {
      renderPreview(msg.currentDoc, msg.previewSummary);
      renderHistory(msg.history || []);
      renderDiagnostics(msg.capabilities);
    }
  });

  function renderPreview(doc, summary) {
    const container = document.getElementById('preview-container');
    const meta = document.getElementById('preview-meta');
    if (!doc) {
      meta.textContent = '';
      container.innerHTML = '<div class="empty-state">Press <strong>Ctrl+Alt+Shift+S</strong> to capture any region on screen, or <strong>Ctrl+Alt+Shift+C</strong> for Smart Copy.</div>';
      return;
    }
    meta.textContent = Math.round((doc.overallConfidence || 0) * 100) + '% conf';
    container.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'badge-row';
    header.innerHTML = '<span class="badge">' + escapeHtml(doc.extractionMethod) + '</span>' +
      '<span class="badge badge-subtle">' + escapeHtml(summary || '') + '</span>';
    container.appendChild(header);

    if (doc.sensitiveFindings && doc.sensitiveFindings.length > 0) {
      const warn = document.createElement('div');
      warn.className = 'warn-banner';
      warn.innerHTML = '<div><strong>Sensitive content detected (' + doc.sensitiveFindings.length + '):</strong> ' +
        doc.sensitiveFindings.map(f => escapeHtml(f.label)).join(', ') + '</div>' +
        '<div><button class="btn-sm-secondary" id="btn-redact">Redact Secrets</button></div>';
      container.appendChild(warn);
      warn.querySelector('#btn-redact').addEventListener('click', () => {
        vscode.postMessage({ type: 'redact' });
      });
    }

    (doc.blocks || []).forEach((block, idx) => {
      const card = document.createElement('div');
      card.className = 'card';

      const topBar = document.createElement('div');
      topBar.className = 'card-bar';
      topBar.innerHTML = '<span class="badge badge-subtle">' + escapeHtml(block.type) + '</span>' +
        '<div>' +
          (idx > 0 ? '<button class="icon-btn" data-up="' + idx + '" title="Move Up">↑</button>' : '') +
          (idx < doc.blocks.length - 1 ? '<button class="icon-btn" data-down="' + idx + '" title="Move Down">↓</button>' : '') +
          '<button class="icon-btn" data-del="' + escapeHtml(block.id) + '" title="Remove Block">✕</button>' +
        '</div>';
      card.appendChild(topBar);

      topBar.querySelectorAll('[data-up]').forEach(b => b.addEventListener('click', () => {
        vscode.postMessage({ type: 'moveBlock', from: idx, to: idx - 1 });
      }));
      topBar.querySelectorAll('[data-down]').forEach(b => b.addEventListener('click', () => {
        vscode.postMessage({ type: 'moveBlock', from: idx, to: idx + 1 });
      }));
      topBar.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => {
        vscode.postMessage({ type: 'removeBlock', blockId: block.id });
      }));

      if (block.type === 'text' || block.type === 'heading' || block.type === 'code' || block.type === 'diagram') {
        const ta = document.createElement('textarea');
        ta.value = block.type === 'code' ? block.code : (block.type === 'diagram' ? (block.source || '') : block.text);
        ta.addEventListener('change', () => {
          vscode.postMessage({ type: 'updateBlockText', blockId: block.id, value: ta.value });
        });
        card.appendChild(ta);
      } else if (block.type === 'table') {
        const wrap = document.createElement('div');
        wrap.className = 'table-wrap';
        const tbl = document.createElement('table');
        tbl.className = 'preview-table';
        const thead = document.createElement('thead');
        thead.innerHTML = '<tr>' + block.headers.map(h => '<th>' + escapeHtml(h) + '</th>').join('') + '</tr>';
        tbl.appendChild(thead);
        const tbody = document.createElement('tbody');
        block.rows.forEach((r, rIdx) => {
          const tr = document.createElement('tr');
          r.forEach((cell, cIdx) => {
            const td = document.createElement('td');
            const inp = document.createElement('input');
            inp.value = cell.text;
            inp.addEventListener('change', () => {
              vscode.postMessage({ type: 'updateTableCell', blockId: block.id, row: rIdx, col: cIdx, value: inp.value });
            });
            td.appendChild(inp);
            tr.appendChild(td);
          });
          tbody.appendChild(tr);
        });
        tbl.appendChild(tbody);
        wrap.appendChild(tbl);
        card.appendChild(wrap);
      } else if (block.type === 'image') {
        const img = document.createElement('img');
        img.className = 'preview-img';
        img.src = 'data:' + block.mimeType + ';base64,' + block.dataBase64;
        card.appendChild(img);
      } else {
        const div = document.createElement('div');
        div.textContent = JSON.stringify(block);
        card.appendChild(div);
      }

      container.appendChild(card);
    });

    const actions = document.createElement('div');
    actions.className = 'row-actions';
    actions.innerHTML = '<select id="copy-fmt" style="width:auto; flex:1;">' +
      '<option value="auto">Auto (Rich)</option>' +
      '<option value="markdown">Markdown</option>' +
      '<option value="plain">Plain Text</option>' +
      '<option value="html">HTML</option>' +
      '<option value="csv">CSV</option>' +
      '<option value="json">JSON</option>' +
      '<option value="image">Image (PNG)</option>' +
      '</select>' +
      '<button class="btn-sm-primary" id="btn-copy-preview">Copy</button>' +
      '<button class="btn-sm-secondary" id="btn-export-preview">Export</button>';
    container.appendChild(actions);

    const copyBtn = actions.querySelector('#btn-copy-preview');
    copyBtn.addEventListener('click', () => {
      const fmt = actions.querySelector('#copy-fmt').value;
      vscode.postMessage({ type: 'copy', format: fmt });
      copyBtn.textContent = 'Copied ✓';
      setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1400);
    });
    actions.querySelector('#btn-export-preview').addEventListener('click', () => {
      vscode.postMessage({ type: 'export' });
    });
  }

  function renderHistory(items) {
    document.getElementById('history-count').textContent = String(items.length);
    const list = document.getElementById('history-list');
    if (items.length === 0) {
      list.innerHTML = '<div class="empty-state" style="padding:10px;">No captures in history yet.</div>';
      return;
    }
    list.innerHTML = '';
    items.forEach((item) => {
      const el = document.createElement('div');
      el.className = 'history-item';
      el.innerHTML = '<div class="history-top">' +
        '<span class="history-title">' + escapeHtml(item.title) + '</span>' +
        '<span style="white-space:nowrap;">' +
          '<button class="icon-btn" data-fav="' + escapeHtml(item.id) + '">' + (item.favorite ? '★' : '☆') + '</button>' +
          '<button class="icon-btn" data-del="' + escapeHtml(item.id) + '">✕</button>' +
        '</span>' +
      '</div>' +
      '<div class="history-meta"><span>' + escapeHtml(item.category) + ' · ' + escapeHtml(item.extractionMethod) + '</span><span>' + formatRelTime(item.capturedAt) + '</span></div>';

      el.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        vscode.postMessage({ type: 'selectHistory', id: item.id });
        switchTab('capture');
      });
      el.querySelector('[data-fav]').addEventListener('click', () => {
        vscode.postMessage({ type: 'toggleFavorite', id: item.id });
      });
      el.querySelector('[data-del]').addEventListener('click', () => {
        vscode.postMessage({ type: 'deleteHistory', id: item.id });
      });
      list.appendChild(el);
    });
  }

  function renderDiagnostics(caps) {
    const el = document.getElementById('diagnostics-list');
    if (!caps) {
      el.textContent = 'Checking capabilities...';
      return;
    }
    const rows = [
      ['Native VS Code API', true],
      ['Accessibility (' + caps.platform + ')', caps.accessibilityExtraction],
      ['Screen Capture', caps.screenCapture],
      ['Local OCR (Tesseract)', true],
      ['Rich Clipboard', caps.richClipboard],
    ];
    el.innerHTML = rows.map(([label, ok]) =>
      '<div class="cap-row"><span>' + escapeHtml(label) + '</span><span><span class="status-dot ' + (ok ? '' : 'fallback') + '"></span>' + (ok ? 'Ready' : 'Fallback') + '</span></div>'
    ).join('');
  }

  function formatRelTime(iso) {
    if (!iso) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (diffSec < 60) return 'Just now';
    if (diffSec < 3600) return Math.floor(diffSec / 60) + 'm ago';
    if (diffSec < 86400) return Math.floor(diffSec / 3600) + 'h ago';
    return Math.floor(diffSec / 86400) + 'd ago';
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
  }
}

function getNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let text = '';
  for (let i = 0; i < 24; i++) {
    text += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return text;
}
