import path from 'node:path';
import * as vscode from 'vscode';
import { CaptureRequest } from '@clipverse/capture-core';
import { RichClipboardEngine } from '@clipverse/clipboard-engine';
import { CaptureDocument } from '@clipverse/content-model';
import { exportDocument, writeExportToFile } from '@clipverse/export-engine';
import { createDefaultPipeline } from '@clipverse/extraction-providers';
import { HistoryStore } from '@clipverse/history-store';
import { LocalOcrEngine } from '@clipverse/ocr-engine';
import { createPlatformAdapter } from '@clipverse/platform-adapters';
import { redactCaptureDocument, scanDocumentForSecrets, validateCaptureByteSize } from '@clipverse/security';
import { createCancellationTokenSource, ExportFormat } from '@clipverse/shared';
import { openDemoWebviewPanel } from './demoWebview';
import { ClipVerseSidebarProvider } from './sidebarProvider';

let ocrEngine: LocalOcrEngine | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const cfg = () => vscode.workspace.getConfiguration('clipverse');

  const cachePath = path.join(context.globalStorageUri.fsPath, 'tessdata');
  ocrEngine = new LocalOcrEngine(cachePath);
  const pipeline = createDefaultPipeline(ocrEngine);

  const platformAdapter = createPlatformAdapter();
  const clipboardEngine = new RichClipboardEngine(platformAdapter, {
    writeText: async (text: string) => {
      await vscode.env.clipboard.writeText(text);
    },
  });

  const historyStore = new HistoryStore({
    storageFilePath: path.join(context.globalStorageUri.fsPath, 'history.json'),
    enabled: cfg().get<boolean>('history.enabled', true),
    maxEntries: cfg().get<number>('history.maxEntries', 100),
    retentionDays: cfg().get<number>('history.retentionDays', 30),
  });

  let currentDoc: CaptureDocument | null = null;

  const sidebar = new ClipVerseSidebarProvider(context.extensionUri, {
    onRunCommand: async (commandId: string) => {
      await vscode.commands.executeCommand(commandId);
    },
    onCopyPreview: async (format) => {
      if (!currentDoc) {
        vscode.window.showInformationMessage('ClipVerse: No capture in preview.');
        return;
      }
      const res = await clipboardEngine.copyDocument(currentDoc, format);
      vscode.window.showInformationMessage(
        `ClipVerse: Copied (${res.formatsWritten.join(', ')})` +
          (res.warnings.length > 0 ? ` — ${res.warnings[0]}` : ''),
      );
    },
    onExportPreview: async () => {
      await vscode.commands.executeCommand('clipverse.exportCapture');
    },
    onUpdateDocument: (doc) => {
      currentDoc = doc;
    },
    onRedactPreview: async () => {
      if (!currentDoc) return;
      const { redactedDocument } = redactCaptureDocument(currentDoc);
      currentDoc = redactedDocument;
      sidebar.setCurrentDocument(currentDoc);
      vscode.window.showInformationMessage('ClipVerse: Sensitive values redacted in preview.');
    },
    onSelectHistory: async (id) => {
      const entry = await historyStore.getById(id);
      if (!entry) return;
      currentDoc = entry.document;
      sidebar.setCurrentDocument(currentDoc);
    },
    onToggleFavorite: async (id) => {
      await historyStore.toggleFavorite(id);
      sidebar.setHistory(await historyStore.list());
    },
    onDeleteHistory: async (id) => {
      await historyStore.delete(id);
      sidebar.setHistory(await historyStore.list());
    },
    onSearchHistory: async (query, favoritesOnly) => {
      sidebar.setHistory(await historyStore.list({ query, favoritesOnly }));
    },
    onRefreshDiagnostics: async () => {
      sidebar.setCapabilities(await platformAdapter.getCapabilities());
    },
  });

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(ClipVerseSidebarProvider.viewType, sidebar),
  );

  // Initialize sidebar data
  sidebar.setHistory(await historyStore.list());
  sidebar.setCapabilities(await platformAdapter.getCapabilities());

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('clipverse.history')) {
        historyStore.updateOptions({
          enabled: cfg().get<boolean>('history.enabled', true),
          maxEntries: cfg().get<number>('history.maxEntries', 100),
          retentionDays: cfg().get<number>('history.retentionDays', 30),
        });
      }
    }),
  );

  async function finalizeCapture(
    doc: CaptureDocument,
    copyMode: 'auto' | 'markdown' | 'plain' | 'image' = 'auto',
  ): Promise<void> {
    let finalDoc = doc;
    const warnOnSecrets = cfg().get<boolean>('security.warnOnSecrets', true);
    const scan = scanDocumentForSecrets(finalDoc);

    if (scan.hasSensitiveContent && warnOnSecrets) {
      const choice = await vscode.window.showWarningMessage(
        `ClipVerse detected ${scan.findings.length} potential secret(s) (${scan.findings[0]?.label}).`,
        'Redact & Copy',
        'Copy Without Saving History',
        'Cancel',
      );
      if (choice === 'Cancel' || !choice) {
        return;
      }
      if (choice === 'Redact & Copy') {
        finalDoc = redactCaptureDocument(finalDoc).redactedDocument;
      }
    }

    currentDoc = finalDoc;
    sidebar.setCurrentDocument(finalDoc);

    const copyResult = await clipboardEngine.copyDocument(finalDoc, copyMode);
    await historyStore.add(finalDoc);
    sidebar.setHistory(await historyStore.list());

    vscode.window.showInformationMessage(
      `ClipVerse captured via ${finalDoc.extractionMethod} (${Math.round(finalDoc.overallConfidence * 100)}% conf) → ${copyResult.formatsWritten.join(', ')}`,
    );
  }

  async function buildEditorOrContextRequest(mode: CaptureRequest['mode']): Promise<CaptureRequest> {
    const editor = vscode.window.activeTextEditor;
    const ocrLanguage = cfg().get<string>('ocr.language', 'eng');

    if (editor) {
      const sel = editor.selection;
      const selectedText = !sel.isEmpty ? editor.document.getText(sel) : undefined;
      return {
        mode,
        selectedText,
        documentText: editor.document.getText(),
        languageId: editor.document.languageId,
        filePath: editor.document.uri.scheme === 'file' ? editor.document.uri.fsPath : undefined,
        sourceHint: {
          kind: 'editor',
          uri: editor.document.uri.toString(),
          languageId: editor.document.languageId,
        },
        ocrLanguage,
      };
    }

    // Check active tab for image/file URI
    const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab;
    const tabInput = activeTab?.input as { uri?: vscode.Uri } | undefined;
    if (tabInput?.uri && tabInput.uri.scheme === 'file') {
      return {
        mode,
        filePath: tabInput.uri.fsPath,
        preferOriginalAsset: true,
        sourceHint: { kind: 'workspace-file', uri: tabInput.uri.toString() },
        ocrLanguage,
      };
    }

    // Check active terminal
    if (vscode.window.activeTerminal) {
      await vscode.commands.executeCommand('workbench.action.terminal.copySelection');
      const clipText = await vscode.env.clipboard.readText();
      if (clipText) {
        return {
          mode,
          terminalText: clipText,
          sourceHint: { kind: 'terminal', panelName: vscode.window.activeTerminal.name },
          ocrLanguage,
        };
      }
    }

    // Try OS accessibility fallback
    const a11yText = await platformAdapter.extractAccessibilityText().catch(() => null);
    return {
      mode,
      accessibilityText: a11yText ?? undefined,
      sourceHint: { kind: 'webview', panelName: activeTab?.label },
      ocrLanguage,
    };
  }

  const register = (id: string, handler: () => Promise<void>) => {
    context.subscriptions.push(
      vscode.commands.registerCommand(id, async () => {
        try {
          await handler();
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          vscode.window.showErrorMessage(`ClipVerse: ${msg}`);
        }
      }),
    );
  };

  register('clipverse.smartCopy', async () => {
    const req = await buildEditorOrContextRequest('smart-copy');
    const result = await pipeline.execute(req);
    await finalizeCapture(result.document, 'auto');
  });

  register('clipverse.captureRegion', async () => {
    const selection = await platformAdapter.captureRegionInteractive();
    if (!selection) return;
    validateCaptureByteSize(selection.buffer.byteLength, cfg().get<number>('capture.maxBytes', 26214400));

    let chosenMode = cfg().get<'both' | 'image' | 'ocr' | 'ask'>('region.defaultAction', 'both');
    if (chosenMode === 'ask') {
      const action = await vscode.window.showQuickPick(
        [
          { label: 'Copy Image & Extract Text (Recommended)', mode: 'both' as const },
          { label: 'Copy Screenshot as Image (PNG)', mode: 'image' as const },
          { label: 'Extract Text via Local OCR', mode: 'ocr' as const },
        ],
        { placeHolder: 'Choose how to process the captured region' },
      );
      if (!action) return;
      chosenMode = action.mode;
    }

    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'ClipVerse: Capturing & analyzing region...', cancellable: true },
      async (_progress, vsToken) => {
        const cts = createCancellationTokenSource();
        vsToken.onCancellationRequested(() => cts.cancel());

        if (chosenMode === 'image') {
          const res = await pipeline.execute({
            mode: 'region-capture',
            imageBuffer: selection.buffer,
            cancellationToken: cts.token,
          });
          await finalizeCapture(res.document, 'image');
        } else {
          // Extract text and/or table via local OCR; only show text/table in preview
          try {
            const ocrRes = await pipeline.execute({
              mode: 'smart-object',
              imageBuffer: selection.buffer,
              ocrLanguage: cfg().get<string>('ocr.language', 'eng'),
              cancellationToken: cts.token,
            });
            const hasContent = ocrRes.document.blocks.some(
              (b) =>
                (b.type === 'table' && (b.headers.length > 0 || b.rows.length > 0)) ||
                (b.type === 'text' && b.text.trim().length > 0),
            );
            if (hasContent) {
              await finalizeCapture(ocrRes.document, chosenMode === 'ocr' ? 'plain' : 'auto');
            } else {
              const imgRes = await pipeline.execute({
                mode: 'region-capture',
                imageBuffer: selection.buffer,
                cancellationToken: cts.token,
              });
              await finalizeCapture(imgRes.document, 'image');
            }
          } catch {
            const imgRes = await pipeline.execute({
              mode: 'region-capture',
              imageBuffer: selection.buffer,
              cancellationToken: cts.token,
            });
            await finalizeCapture(imgRes.document, 'image');
          }
        }
        cts.dispose();
      },
    );
  });

  register('clipverse.captureActivePanel', async () => {
    const req = await buildEditorOrContextRequest('active-panel');
    try {
      const res = await pipeline.execute(req);
      await finalizeCapture(res.document, 'auto');
    } catch {
      // Fallback to region capture when panel boundary is isolated
      await vscode.commands.executeCommand('clipverse.captureRegion');
    }
  });

  register('clipverse.captureWindow', async () => {
    const win = await platformAdapter.getActiveWindowBounds();
    const img = await platformAdapter.captureScreenRegion(win?.bounds);
    validateCaptureByteSize(img.byteLength, cfg().get<number>('capture.maxBytes', 26214400));
    const res = await pipeline.execute({
      mode: 'window-capture',
      imageBuffer: img,
      sourceHint: { kind: 'window', appTitle: win?.title },
    });
    await finalizeCapture(res.document, 'image');
  });

  register('clipverse.captureScrollable', async () => {
    const frames: Buffer[] = [];
    const win = await platformAdapter.getActiveWindowBounds();
    if (!win) {
      throw new Error('Could not detect active window bounds for scroll capture.');
    }

    let capturing = true;
    while (capturing && frames.length < 15) {
      const frame = await platformAdapter.captureScreenRegion(win.bounds);
      frames.push(frame);
      const next = await vscode.window.showInformationMessage(
        `ClipVerse captured frame ${frames.length}. Scroll down in the target panel, then click Capture Next or Finish & Stitch.`,
        'Capture Next Frame',
        'Finish & Stitch',
        'Cancel',
      );
      if (next === 'Capture Next Frame') {
        continue;
      }
      if (next === 'Finish & Stitch') {
        capturing = false;
      } else {
        return;
      }
    }

    const res = await pipeline.execute({
      mode: 'full-content',
      scrollFrames: frames,
      sourceHint: { kind: 'webview', appTitle: win.title },
    });
    await finalizeCapture(res.document, 'image');
  });

  register('clipverse.copyAsMarkdown', async () => {
    const req = await buildEditorOrContextRequest('smart-copy');
    const res = await pipeline.execute(req);
    await finalizeCapture(res.document, 'markdown');
  });

  register('clipverse.copyAsImage', async () => {
    const selection = await platformAdapter.captureRegionInteractive();
    if (!selection) return;
    const res = await pipeline.execute({
      mode: 'region-capture',
      imageBuffer: selection.buffer,
    });
    await finalizeCapture(res.document, 'image');
  });

  register('clipverse.extractText', async () => {
    const selection = await platformAdapter.captureRegionInteractive();
    if (!selection) return;
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'ClipVerse: Running local OCR...', cancellable: true },
      async (_progress, vsToken) => {
        const cts = createCancellationTokenSource();
        vsToken.onCancellationRequested(() => cts.cancel());
        const res = await pipeline.execute({
          mode: 'smart-object',
          imageBuffer: selection.buffer,
          ocrLanguage: cfg().get<string>('ocr.language', 'eng'),
          cancellationToken: cts.token,
        });
        await finalizeCapture(res.document, 'plain');
        cts.dispose();
      },
    );
  });

  register('clipverse.extractTable', async () => {
    const req = await buildEditorOrContextRequest('smart-copy');
    const res = await pipeline.execute(req);
    await finalizeCapture(res.document, 'auto');
  });

  register('clipverse.copyOriginalAsset', async () => {
    const req = await buildEditorOrContextRequest('smart-copy');
    req.preferOriginalAsset = true;
    const res = await pipeline.execute(req);
    await finalizeCapture(res.document, 'auto');
  });

  register('clipverse.openHistory', async () => {
    await vscode.commands.executeCommand('clipverse.sidebar.focus');
  });

  register('clipverse.exportCapture', async () => {
    if (!currentDoc) {
      vscode.window.showInformationMessage('ClipVerse: Capture something first before exporting.');
      return;
    }

    const formats: ExportFormat[] = [
      'markdown',
      'txt',
      'html',
      'json',
      'csv',
      'tsv',
      'xlsx',
      'png',
      'jpeg',
      'webp',
      'svg',
      'pdf',
      'docx',
      'zip',
    ];
    const picked = await vscode.window.showQuickPick(formats, {
      placeHolder: 'Select export format',
    });
    if (!picked) return;

    const ext = picked === 'markdown' ? 'md' : picked;
    const uri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(`clipverse-capture.${ext}`),
      filters: { [picked.toUpperCase()]: [ext] },
    });
    if (!uri) return;

    const output = await exportDocument(currentDoc, picked as ExportFormat);
    await writeExportToFile(output, uri.fsPath);
    vscode.window.showInformationMessage(`ClipVerse: Exported to ${uri.fsPath}`);
  });

  register('clipverse.clearHistory', async () => {
    const confirm = await vscode.window.showWarningMessage(
      'Delete all locally stored ClipVerse capture history?',
      { modal: true },
      'Delete All',
    );
    if (confirm === 'Delete All') {
      await historyStore.clearAll();
      sidebar.setHistory([]);
      vscode.window.showInformationMessage('ClipVerse: History cleared.');
    }
  });

  register('clipverse.runDiagnostics', async () => {
    const caps = await platformAdapter.getCapabilities();
    sidebar.setCapabilities(caps);
    const channel = vscode.window.createOutputChannel('ClipVerse Diagnostics');
    channel.clear();
    channel.appendLine('ClipVerse Capability Diagnostics');
    channel.appendLine('===============================');
    channel.appendLine(`Platform: ${caps.platform}`);
    channel.appendLine(`Screen Capture: ${caps.screenCapture}`);
    channel.appendLine(`Region Overlay: ${caps.regionOverlay}`);
    channel.appendLine(`Accessibility Extraction: ${caps.accessibilityExtraction}`);
    channel.appendLine(`Image Clipboard: ${caps.imageClipboard}`);
    channel.appendLine(`Rich Clipboard: ${caps.richClipboard}`);
    channel.appendLine('');
    for (const d of caps.details) {
      channel.appendLine(`- ${d}`);
    }
    channel.show();
  });

  register('clipverse.openDemoWebview', async () => {
    openDemoWebviewPanel(context);
  });
}

export async function deactivate(): Promise<void> {
  if (ocrEngine) {
    await ocrEngine.dispose();
    ocrEngine = undefined;
  }
}
