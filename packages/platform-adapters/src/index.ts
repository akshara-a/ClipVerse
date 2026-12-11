import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { BoundingBox, getCurrentPlatform, PlatformId } from '@clipverse/shared';

const execFileAsync = promisify(execFile);

export interface PlatformCapabilities {
  platform: PlatformId;
  screenCapture: boolean;
  regionOverlay: boolean;
  accessibilityExtraction: boolean;
  imageClipboard: boolean;
  richClipboard: boolean;
  details: string[];
}

export interface WindowBoundsInfo {
  title: string;
  bounds: BoundingBox;
}

export interface RichClipboardPayload {
  plainText: string;
  html?: string;
  rtf?: string;
}

export interface PlatformAdapter {
  readonly platform: PlatformId;
  getCapabilities(): Promise<PlatformCapabilities>;
  getActiveWindowBounds(): Promise<WindowBoundsInfo | null>;
  captureRegionInteractive(): Promise<{ buffer: Buffer; bounds: BoundingBox } | null>;
  captureScreenRegion(bounds?: BoundingBox): Promise<Buffer>;
  extractAccessibilityText(): Promise<string | null>;
  writeImageToClipboard(pngBuffer: Buffer): Promise<void>;
  writeRichToClipboard(payload: RichClipboardPayload): Promise<void>;
}

export function formatCfHtml(htmlFragment: string): string {
  const fullHtml = `<!DOCTYPE html><html><body><!--StartFragment-->${htmlFragment}<!--EndFragment--></body></html>`;
  const headerTemplate = [
    'Version:0.9',
    'StartHTML:0000000000',
    'EndHTML:0000000000',
    'StartFragment:0000000000',
    'EndFragment:0000000000',
    '',
  ].join('\r\n');

  const startHtml = Buffer.byteLength(headerTemplate, 'utf8');
  const startFragMarker = '<!--StartFragment-->';
  const endFragMarker = '<!--EndFragment-->';
  const startFragment =
    startHtml + Buffer.byteLength(fullHtml.slice(0, fullHtml.indexOf(startFragMarker) + startFragMarker.length), 'utf8');
  const endFragment =
    startHtml + Buffer.byteLength(fullHtml.slice(0, fullHtml.indexOf(endFragMarker)), 'utf8');
  const endHtml = startHtml + Buffer.byteLength(fullHtml, 'utf8');

  const pad = (n: number) => String(n).padStart(10, '0');
  const header = [
    'Version:0.9',
    `StartHTML:${pad(startHtml)}`,
    `EndHTML:${pad(endHtml)}`,
    `StartFragment:${pad(startFragment)}`,
    `EndFragment:${pad(endFragment)}`,
    '',
  ].join('\r\n');

  return header + fullHtml;
}

export class WindowsPlatformAdapter implements PlatformAdapter {
  readonly platform: PlatformId = 'win32';

  private async runPowerShell(script: string, timeoutMs = 60_000): Promise<string> {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded],
      { timeout: timeoutMs, maxBuffer: 25 * 1024 * 1024 },
    );
    return stdout.trim();
  }

  async getCapabilities(): Promise<PlatformCapabilities> {
    return {
      platform: 'win32',
      screenCapture: true,
      regionOverlay: true,
      accessibilityExtraction: true,
      imageClipboard: true,
      richClipboard: true,
      details: [
        'Windows screen capture via .NET System.Drawing / Win32 CopyFromScreen',
        'Windows region overlay via DPI-aware WinForms selector',
        'Windows accessibility extraction via UIAutomationClient',
        'Windows rich clipboard (CF_TEXT, CF_HTML, CF_RTF, Bitmap)',
      ],
    };
  }

  async getActiveWindowBounds(): Promise<WindowBoundsInfo | null> {
    const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class Win32Window {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
}
"@
$hwnd = [Win32Window]::GetForegroundWindow()
if ($hwnd -eq [IntPtr]::Zero) { exit 0 }
$rect = New-Object Win32Window+RECT
[Win32Window]::GetWindowRect($hwnd, [ref]$rect) | Out-Null
$sb = New-Object System.Text.StringBuilder 512
[Win32Window]::GetWindowText($hwnd, $sb, $sb.Capacity) | Out-Null
$obj = @{
  title = $sb.ToString()
  x = $rect.Left
  y = $rect.Top
  width = [Math]::Max(1, $rect.Right - $rect.Left)
  height = [Math]::Max(1, $rect.Bottom - $rect.Top)
}
$obj | ConvertTo-Json -Compress
`;
    const out = await this.runPowerShell(script, 10_000);
    if (!out) return null;
    const parsed = JSON.parse(out) as { title: string; x: number; y: number; width: number; height: number };
    return {
      title: parsed.title || 'Active Window',
      bounds: { x: parsed.x, y: parsed.y, width: parsed.width, height: parsed.height },
    };
  }

  async captureRegionInteractive(): Promise<{ buffer: Buffer; bounds: BoundingBox } | null> {
    const tmpFile = path.join(os.tmpdir(), `clipverse_region_${Date.now()}.png`);
    const escapedPath = tmpFile.replace(/'/g, "''");
    const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class DpiHelper {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public static void EnablePerMonitorDpi() {
    try {
      if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) {
        SetProcessDPIAware();
      }
    } catch {
      SetProcessDPIAware();
    }
  }
}
"@
[DpiHelper]::EnablePerMonitorDpi() | Out-Null
$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
$form = New-Object System.Windows.Forms.Form
$form.FormBorderStyle = 'None'
$form.StartPosition = 'Manual'
$form.Bounds = $vs
$form.TopMost = $true
$form.BackColor = [System.Drawing.Color]::Black
$form.Opacity = 0.25
$form.Cursor = [System.Windows.Forms.Cursors]::Cross
$form.ShowInTaskbar = $false

$hint = New-Object System.Windows.Forms.Label
$hint.Text = "ClipVerse: Drag to capture any region on screen (Esc to cancel)"
$hint.ForeColor = [System.Drawing.Color]::White
$hint.BackColor = [System.Drawing.Color]::FromArgb(200, 24, 24, 28)
$hint.Font = New-Object System.Drawing.Font("Segoe UI", 10, [System.Drawing.FontStyle]::Bold)
$hint.AutoSize = $true
$hint.Padding = New-Object System.Windows.Forms.Padding(10, 6, 10, 6)
$hint.Location = New-Object System.Drawing.Point(24, 24)
$form.Controls.Add($hint)

$script:dragging = $false
$script:startPt = [System.Drawing.Point]::Empty
$script:endPt = [System.Drawing.Point]::Empty
$script:cancelled = $false

$form.Add_KeyDown({
  if ($_.KeyCode -eq 'Escape') {
    $script:cancelled = $true
    $form.Close()
  }
})
$form.Add_MouseDown({
  if ($_.Button -eq 'Left') {
    $script:dragging = $true
    $script:startPt = [System.Windows.Forms.Cursor]::Position
    $script:endPt = $script:startPt
  }
})
$form.Add_MouseMove({
  if ($script:dragging) {
    $script:endPt = [System.Windows.Forms.Cursor]::Position
    $form.Invalidate()
  }
})
$form.Add_MouseUp({
  if ($script:dragging) {
    $script:dragging = $false
    $script:endPt = [System.Windows.Forms.Cursor]::Position
    $form.Close()
  }
})
$form.Add_Paint({
  if ($script:dragging) {
    $x = [Math]::Min($script:startPt.X, $script:endPt.X) - $vs.Left
    $y = [Math]::Min($script:startPt.Y, $script:endPt.Y) - $vs.Top
    $w = [Math]::Abs($script:endPt.X - $script:startPt.X)
    $h = [Math]::Abs($script:endPt.Y - $script:startPt.Y)
    if ($w -gt 1 -and $h -gt 1) {
      $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::DeepSkyBlue, 2)
      $_.Graphics.DrawRectangle($pen, $x, $y, $w, $h)
      $pen.Dispose()
    }
  }
})

[void]$form.ShowDialog()
if ($script:cancelled) { exit 0 }
$x = [Math]::Min($script:startPt.X, $script:endPt.X)
$y = [Math]::Min($script:startPt.Y, $script:endPt.Y)
$w = [Math]::Abs($script:endPt.X - $script:startPt.X)
$h = [Math]::Abs($script:endPt.Y - $script:startPt.Y)
if ($w -lt 4 -or $h -lt 4) { exit 0 }

Start-Sleep -Milliseconds 120
$bmp = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size($w, $h)))
$bmp.Save('${escapedPath}', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
@{ x = $x; y = $y; width = $w; height = $h } | ConvertTo-Json -Compress
`;

    try {
      const out = await this.runPowerShell(script, 120_000);
      if (!out) return null;
      const bounds = JSON.parse(out) as BoundingBox;
      const buffer = await fs.readFile(tmpFile);
      return { buffer, bounds };
    } finally {
      await fs.unlink(tmpFile).catch(() => undefined);
    }
  }

  async captureScreenRegion(bounds?: BoundingBox): Promise<Buffer> {
    const tmpFile = path.join(os.tmpdir(), `clipverse_cap_${Date.now()}.png`);
    const escapedPath = tmpFile.replace(/'/g, "''");
    const regionSetup = bounds
      ? `$x = ${Math.round(bounds.x)}; $y = ${Math.round(bounds.y)}; $w = ${Math.max(1, Math.round(bounds.width))}; $h = ${Math.max(1, Math.round(bounds.height))};`
      : `$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen; $x = $vs.Left; $y = $vs.Top; $w = $vs.Width; $h = $vs.Height;`;

    const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class DpiHelper2 {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
"@
[DpiHelper2]::SetProcessDPIAware() | Out-Null
${regionSetup}
$bmp = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size($w, $h)))
$bmp.Save('${escapedPath}', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
`;

    try {
      await this.runPowerShell(script, 20_000);
      return await fs.readFile(tmpFile);
    } finally {
      await fs.unlink(tmpFile).catch(() => undefined);
    }
  }

  async extractAccessibilityText(): Promise<string | null> {
    const script = `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$focused = [System.Windows.Automation.AutomationElement]::FocusedElement
if ($null -eq $focused) { exit 0 }
$results = New-Object System.Collections.Generic.List[string]
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$queue = New-Object System.Collections.Generic.Queue[System.Windows.Automation.AutomationElement]
$queue.Enqueue($focused)
$visited = 0
while ($queue.Count -gt 0 -and $visited -lt 250) {
  $el = $queue.Dequeue()
  $visited++
  $name = $el.Current.Name
  if (-not [string]::IsNullOrWhiteSpace($name)) {
    $results.Add($name.Trim())
  }
  $child = $walker.GetFirstChild($el)
  while ($null -ne $child) {
    $queue.Enqueue($child)
    $child = $walker.GetNextSibling($child)
  }
}
($results | Select-Object -Unique) -join [Environment]::NewLine
`;
    const out = await this.runPowerShell(script, 15_000);
    return out.length > 0 ? out : null;
  }

  async writeImageToClipboard(pngBuffer: Buffer): Promise<void> {
    const tmpFile = path.join(os.tmpdir(), `clipverse_img_${Date.now()}.png`);
    const escapedPath = tmpFile.replace(/'/g, "''");
    await fs.writeFile(tmpFile, pngBuffer);
    const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile('${escapedPath}')
[System.Windows.Forms.Clipboard]::SetImage($img)
$img.Dispose()
`;
    try {
      await this.runPowerShell(script, 15_000);
    } finally {
      await fs.unlink(tmpFile).catch(() => undefined);
    }
  }

  async writeRichToClipboard(payload: RichClipboardPayload): Promise<void> {
    const tmpPlain = path.join(os.tmpdir(), `clipverse_txt_${Date.now()}.txt`);
    const tmpHtml = path.join(os.tmpdir(), `clipverse_html_${Date.now()}.txt`);
    const tmpRtf = path.join(os.tmpdir(), `clipverse_rtf_${Date.now()}.rtf`);

    await fs.writeFile(tmpPlain, payload.plainText, 'utf8');
    if (payload.html) {
      await fs.writeFile(tmpHtml, formatCfHtml(payload.html), 'utf8');
    }
    if (payload.rtf) {
      await fs.writeFile(tmpRtf, payload.rtf, 'utf8');
    }

    const script = `
Add-Type -AssemblyName System.Windows.Forms
$dataObj = New-Object System.Windows.Forms.DataObject
$plain = [System.IO.File]::ReadAllText('${tmpPlain.replace(/'/g, "''")}', [System.Text.Encoding]::UTF8)
$dataObj.SetData([System.Windows.Forms.DataFormats]::UnicodeText, $true, $plain)
$dataObj.SetData([System.Windows.Forms.DataFormats]::Text, $true, $plain)
if (Test-Path '${tmpHtml.replace(/'/g, "''")}') {
  $html = [System.IO.File]::ReadAllText('${tmpHtml.replace(/'/g, "''")}', [System.Text.Encoding]::UTF8)
  $dataObj.SetData([System.Windows.Forms.DataFormats]::Html, $true, $html)
}
if (Test-Path '${tmpRtf.replace(/'/g, "''")}') {
  $rtf = [System.IO.File]::ReadAllText('${tmpRtf.replace(/'/g, "''")}', [System.Text.Encoding]::UTF8)
  $dataObj.SetData([System.Windows.Forms.DataFormats]::Rtf, $true, $rtf)
}
[System.Windows.Forms.Clipboard]::SetDataObject($dataObj, $true)
`;

    try {
      await this.runPowerShell(script, 15_000);
    } finally {
      await Promise.all([
        fs.unlink(tmpPlain).catch(() => undefined),
        fs.unlink(tmpHtml).catch(() => undefined),
        fs.unlink(tmpRtf).catch(() => undefined),
      ]);
    }
  }
}

export class UnsupportedPlatformAdapter implements PlatformAdapter {
  constructor(public readonly platform: PlatformId) {}

  async getCapabilities(): Promise<PlatformCapabilities> {
    return {
      platform: this.platform,
      screenCapture: false,
      regionOverlay: false,
      accessibilityExtraction: false,
      imageClipboard: false,
      richClipboard: false,
      details: [`Platform "${this.platform}" relies on VS Code APIs only; OS capture is not yet enabled.`],
    };
  }

  async getActiveWindowBounds(): Promise<WindowBoundsInfo | null> {
    return null;
  }

  async captureRegionInteractive(): Promise<{ buffer: Buffer; bounds: BoundingBox } | null> {
    throw new Error(`Interactive region capture is not supported on platform "${this.platform}".`);
  }

  async captureScreenRegion(): Promise<Buffer> {
    throw new Error(`Screen capture is not supported on platform "${this.platform}".`);
  }

  async extractAccessibilityText(): Promise<string | null> {
    return null;
  }

  async writeImageToClipboard(): Promise<void> {
    throw new Error(`Image clipboard is not supported on platform "${this.platform}".`);
  }

  async writeRichToClipboard(): Promise<void> {
    throw new Error(`Rich clipboard is not supported on platform "${this.platform}".`);
  }
}

export function createPlatformAdapter(): PlatformAdapter {
  const platform = getCurrentPlatform();
  if (platform === 'win32') {
    return new WindowsPlatformAdapter();
  }
  return new UnsupportedPlatformAdapter(platform);
}
