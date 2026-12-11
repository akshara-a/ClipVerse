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
  * { box-sizing: border-box; }
  body {
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background);
    margin: 0;
    padding: 10px;
  }
  .section {
    margin-bottom: 14px;
    border-bottom: 1px solid var(--vscode-panel-border);
    padding-bottom: 12px;
  }
  .section-title {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--vscode-descriptionForeground);
    margin-bottom: 8px;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .btn-primary {
    width: 100%;
    padding: 7px 10px;
    border: none;
    border-radius: 4px;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    cursor: pointer;
    font-weight: 600;
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 6px;
  }
  .btn-primary:hover { background: var(--vscode-button-hoverBackground); }
  .kbd {
    font-size: 10px;
    opacity: 0.85;
    font-family: var(--vscode-editor-font-family);
  }
  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
  }
  .btn-secondary {
    padding: 5px 8px;
    border: 1px solid var(--vscode-button-border, var(--vscode-panel-border));
    border-radius: 4px;
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
    cursor: pointer;
    font-size: 12px;
    text-align: left;
  }
  .btn-secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
  .card {
    background: var(--vscode-editor-background);
    border: 1px solid var(--vscode-panel-border);
    border-radius: 5px;
    padding: 8px;
    margin-bottom: 8px;
  }
  .badge {
    display: inline-block;
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 10px;
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
    margin-right: 4px;
  }
  .warn-banner {
    background: var(--vscode-inputValidation-warningBackground);
    border: 1px solid var(--vscode-inputValidation-warningBorder);
    padding: 6px 8px;
    border-radius: 4px;
    margin-bottom: 8px;
    font-size: 12px;
  }
  textarea, input[type="text"], select {
    width: 100%;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
    border-radius: 4px;
    padding: 5px 7px;
    font-family: var(--vscode-editor-font-family);
    font-size: 12px;
  }
  textarea { min-height: 70px; resize: vertical; }
  table.preview-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 11px;
    margin-top: 4px;
  }
  table.preview-table th, table.preview-table td {
    border: 1px solid var(--vscode-panel-border);
    padding: 3px 5px;
  }
  table.preview-table td input {
    border: none;
    background: transparent;
    color: inherit;
    width: 100%;
    font-size: 11px;
  }
  .row-actions {
    display: flex;
    gap: 6px;
    margin-top: 6px;
    align-items: center;
  }
  .history-item {
    padding: 6px 8px;
    border-radius: 4px;
    border: 1px solid transparent;
    cursor: pointer;
    margin-bottom: 4px;
  }
  .history-item:hover {
    background: var(--vscode-list-hoverBackground);
    border-color: var(--vscode-panel-border);
  }
  .history-meta {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    display: flex;
    justify-content: space-between;
    margin-top: 2px;
  }
  .icon-btn {
    background: transparent;
    border: none;
    color: var(--vscode-foreground);
    cursor: pointer;
    padding: 2px 4px;
    font-size: 12px;
    opacity: 0.8;
  }
  .icon-btn:hover { opacity: 1; }
  .cap-row {
    display: flex;
    justify-content: space-between;
    font-size: 12px;
    padding: 2px 0;
  }
  img.preview-img {
    max-width: 100%;
    max-height: 180px;
    border-radius: 4px;
    border: 1px solid var(--vscode-panel-border);
  }
</style>
</head>
<body>
  <div class="section">
    <div class="section-title">
      <span>Quick Capture</span>
      <button class="icon-btn" id="btn-demo" title="Open Demo Fixture">Fixture</button>
    </div>
    <button class="btn-primary" id="btn-smart-copy">
      <span>Smart Copy</span>
      <span class="kbd">Ctrl+Alt+Shift+C</span>
    </button>
    <div class="grid">
      <button class="btn-secondary" data-cmd="clipverse.captureRegion">Capture Region</button>
      <button class="btn-secondary" data-cmd="clipverse.captureActivePanel">Capture Panel</button>
      <button class="btn-secondary" data-cmd="clipverse.extractText">Extract Text</button>
      <button class="btn-secondary" data-cmd="clipverse.extractTable">Extract Table</button>
      <button class="btn-secondary" data-cmd="clipverse.copyAsImage">Copy Image</button>
      <button class="btn-secondary" data-cmd="clipverse.captureScrollable">Scroll Capture</button>
    </div>
  </div>

  <div class="section">
    <div class="section-title">
      <span>Capture Preview</span>
      <span id="preview-meta"></span>
    </div>
    <div id="preview-container">
      <div style="color: var(--vscode-descriptionForeground); font-size: 12px;">
        No capture yet. Use Smart Copy or Capture Region to extract content.
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-title">
      <span>Recent Captures</span>
      <button class="icon-btn" id="btn-clear-history" title="Clear History">Clear</button>
    </div>
    <div style="display:flex; gap:6px; margin-bottom:8px; align-items:center;">
      <input type="text" id="history-search" placeholder="Search captures..." />
      <label style="font-size:11px; white-space:nowrap; display:flex; align-items:center; gap:3px;">
        <input type="checkbox" id="history-fav-only" /> ★
      </label>
    </div>
    <div id="history-list"></div>
  </div>

  <div class="section" style="border-bottom:none;">
    <div class="section-title">
      <span>Capability Diagnostics</span>
      <button class="icon-btn" id="btn-refresh-diag">Refresh</button>
    </div>
    <div id="diagnostics-list"></div>
  </div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();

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
      container.innerHTML = '<div style="color: var(--vscode-descriptionForeground); font-size: 12px;">No capture yet. Use Smart Copy or Capture Region to extract content.</div>';
      return;
    }
    meta.textContent = Math.round((doc.overallConfidence || 0) * 100) + '% conf';
    container.innerHTML = '';

    const header = document.createElement('div');
    header.style.marginBottom = '6px';
    header.innerHTML = '<span class="badge">' + escapeHtml(doc.extractionMethod) + '</span>' +
      '<span class="badge">' + escapeHtml(summary || '') + '</span>';
    container.appendChild(header);

    if (doc.sensitiveFindings && doc.sensitiveFindings.length > 0) {
      const warn = document.createElement('div');
      warn.className = 'warn-banner';
      warn.innerHTML = '<strong>Sensitive content detected (' + doc.sensitiveFindings.length + '):</strong> ' +
        doc.sensitiveFindings.map(f => escapeHtml(f.label)).join(', ') +
        ' <button class="btn-secondary" style="margin-top:4px;" id="btn-redact">Redact Secrets</button>';
      container.appendChild(warn);
      warn.querySelector('#btn-redact').addEventListener('click', () => {
        vscode.postMessage({ type: 'redact' });
      });
    }

    (doc.blocks || []).forEach((block, idx) => {
      const card = document.createElement('div');
      card.className = 'card';

      const topBar = document.createElement('div');
      topBar.style.display = 'flex';
      topBar.style.justifyContent = 'space-between';
      topBar.style.marginBottom = '4px';
      topBar.innerHTML = '<span class="badge">' + escapeHtml(block.type) + '</span>' +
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
        card.appendChild(tbl);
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
      '<button class="btn-secondary" id="btn-copy-preview">Copy</button>' +
      '<button class="btn-secondary" id="btn-export-preview">Export</button>';
    container.appendChild(actions);

    actions.querySelector('#btn-copy-preview').addEventListener('click', () => {
      const fmt = actions.querySelector('#copy-fmt').value;
      vscode.postMessage({ type: 'copy', format: fmt });
    });
    actions.querySelector('#btn-export-preview').addEventListener('click', () => {
      vscode.postMessage({ type: 'export' });
    });
  }

  function renderHistory(items) {
    const list = document.getElementById('history-list');
    if (items.length === 0) {
      list.innerHTML = '<div style="color:var(--vscode-descriptionForeground); font-size:12px;">No captures in history.</div>';
      return;
    }
    list.innerHTML = '';
    items.forEach((item) => {
      const el = document.createElement('div');
      el.className = 'history-item';
      el.innerHTML = '<div style="display:flex; justify-content:space-between; align-items:center;">' +
        '<strong style="font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">' + escapeHtml(item.title) + '</strong>' +
        '<span>' +
          '<button class="icon-btn" data-fav="' + escapeHtml(item.id) + '">' + (item.favorite ? '★' : '☆') + '</button>' +
          '<button class="icon-btn" data-del="' + escapeHtml(item.id) + '">✕</button>' +
        '</span>' +
      '</div>' +
      '<div class="history-meta"><span>' + escapeHtml(item.category) + ' · ' + escapeHtml(item.extractionMethod) + '</span></div>';

      el.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        vscode.postMessage({ type: 'selectHistory', id: item.id });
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
      el.textContent = 'Loading...';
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
      '<div class="cap-row"><span>' + escapeHtml(label) + '</span><span class="badge">' + (ok ? 'Ready' : 'Fallback') + '</span></div>'
    ).join('');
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
