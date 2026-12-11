import * as vscode from 'vscode';

export function openDemoWebviewPanel(context: vscode.ExtensionContext): void {
  const panel = vscode.window.createWebviewPanel(
    'clipverseDemo',
    'ClipVerse Extraction Demo Fixture',
    vscode.ViewColumn.One,
    { enableScripts: true },
  );

  panel.webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>ClipVerse Extraction Demo Fixture</title>
<style>
  body {
    font-family: var(--vscode-font-family);
    color: var(--vscode-editor-foreground);
    background: var(--vscode-editor-background);
    padding: 20px;
    line-height: 1.5;
  }
  .section {
    border: 1px solid var(--vscode-panel-border);
    border-radius: 6px;
    padding: 14px;
    margin-bottom: 16px;
  }
  .non-selectable {
    user-select: none;
    -webkit-user-select: none;
    background: var(--vscode-editorWidget-background);
    padding: 10px;
    border-left: 3px solid var(--vscode-textLink-foreground);
    font-family: var(--vscode-editor-font-family);
  }
  pre {
    background: var(--vscode-textCodeBlock-background);
    padding: 12px;
    border-radius: 4px;
    overflow-x: auto;
  }
  table {
    width: 100%;
    border-collapse: collapse;
  }
  th, td {
    border: 1px solid var(--vscode-panel-border);
    padding: 6px 10px;
    text-align: left;
  }
  .scroll-box {
    height: 180px;
    overflow-y: auto;
    border: 1px solid var(--vscode-panel-border);
    padding: 10px;
  }
</style>
</head>
<body>
  <h1>ClipVerse Extraction Demo Fixture</h1>
  <p>This extension-owned webview tests selectable text, non-selectable text, code, tables, SVG, canvas, and scrollable content.</p>

  <div class="section">
    <h2>1. Selectable Text</h2>
    <p>ClipVerse prioritizes native VS Code APIs and original workspace assets before falling back to accessibility or local OCR.</p>
  </div>

  <div class="section">
    <h2>2. Deliberately Non-Selectable Text (user-select: none)</h2>
    <div class="non-selectable">
      Error: E_ACCESS_DENIED (0x80070005) at pipeline::extract_region<br/>
      Status: Ready for Region Capture + Local OCR verification
    </div>
  </div>

  <div class="section">
    <h2>3. Nested Indented Code Block</h2>
    <pre><code>export async function extractWithFallback(req: CaptureRequest): Promise&lt;CaptureDocument&gt; {
    if (req.selectedText) {
        return fromEditor(req.selectedText);
    }
    return await runOcrPipeline(req);
}</code></pre>
  </div>

  <div class="section">
    <h2>4. Table with Missing Cells</h2>
    <table>
      <thead>
        <tr><th>Provider</th><th>Method</th><th>Confidence</th><th>Notes</th></tr>
      </thead>
      <tbody>
        <tr><td>EditorExtractionProvider</td><td>vscode-api</td><td>0.99</td><td>Preserves indentation</td></tr>
        <tr><td>AccessibilityExtractionProvider</td><td>accessibility</td><td>0.88</td><td></td></tr>
        <tr><td>OCRExtractionProvider</td><td>ocr</td><td>0.82</td><td>Local Tesseract.js</td></tr>
      </tbody>
    </table>
  </div>

  <div class="section">
    <h2>5. Inline SVG Diagram</h2>
    <svg width="360" height="80" viewBox="0 0 360 80" xmlns="http://www.w3.org/2000/svg">
      <rect x="10" y="15" width="95" height="45" rx="6" fill="#2b579a"/>
      <text x="57" y="42" fill="#ffffff" font-size="12" text-anchor="middle">Request</text>
      <path d="M105 37 L135 37" stroke="#888" stroke-width="2"/>
      <rect x="135" y="15" width="95" height="45" rx="6" fill="#217346"/>
      <text x="182" y="42" fill="#ffffff" font-size="12" text-anchor="middle">Pipeline</text>
      <path d="M230 37 L260 37" stroke="#888" stroke-width="2"/>
      <rect x="260" y="15" width="90" height="45" rx="6" fill="#b7472a"/>
      <text x="305" y="42" fill="#ffffff" font-size="12" text-anchor="middle">Export</text>
    </svg>
  </div>

  <div class="section">
    <h2>6. Canvas Chart</h2>
    <canvas id="demo-canvas" width="360" height="90"></canvas>
  </div>

  <div class="section">
    <h2>7. Scrollable Content Container</h2>
    <div class="scroll-box">
      <p>Line 01: Initializing ClipVerse capture pipeline...</p>
      <p>Line 02: Detecting active editor and workspace resources...</p>
      <p>Line 03: Checking platform capabilities (Windows Win32 + UIAutomation)...</p>
      <p>Line 04: Lazy-loading local Tesseract OCR engine...</p>
      <p>Line 05: Scanning capture for accidental secrets...</p>
      <p>Line 06: Normalizing blocks into CaptureDocument...</p>
      <p>Line 07: Writing multi-format clipboard representations...</p>
      <p>Line 08: End of scrollable fixture content.</p>
    </div>
  </div>

<script>
  const canvas = document.getElementById('demo-canvas');
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const bars = [42, 68, 55, 80, 62];
    bars.forEach((h, i) => {
      ctx.fillStyle = '#3794ff';
      ctx.fillRect(20 + i * 65, 85 - h, 40, h);
    });
  }
</script>
</body>
</html>`;

  context.subscriptions.push(panel);
}
