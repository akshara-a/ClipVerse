import crypto from 'node:crypto';

export type PlatformId = 'win32' | 'darwin' | 'linux' | 'unsupported';

export type ExtractionMethod =
  | 'vscode-api'
  | 'native-copy'
  | 'workspace-resource'
  | 'extension-integration'
  | 'accessibility'
  | 'screen-capture'
  | 'ocr'
  | 'manual';

export type CaptureMode =
  | 'smart-copy'
  | 'region-capture'
  | 'active-panel'
  | 'window-capture'
  | 'full-content'
  | 'smart-object';

export type ExportFormat =
  | 'txt'
  | 'markdown'
  | 'html'
  | 'json'
  | 'csv'
  | 'tsv'
  | 'xlsx'
  | 'png'
  | 'jpeg'
  | 'webp'
  | 'svg'
  | 'pdf'
  | 'docx'
  | 'zip';

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
  dpiScale?: number;
}

export interface CancellationToken {
  readonly isCancellationRequested: boolean;
  onCancellationRequested(listener: () => void): { dispose(): void };
}

export function createCancellationTokenSource(): {
  token: CancellationToken;
  cancel: () => void;
  dispose: () => void;
} {
  let cancelled = false;
  let listeners: Array<() => void> = [];

  const token: CancellationToken = {
    get isCancellationRequested() {
      return cancelled;
    },
    onCancellationRequested(listener: () => void) {
      if (cancelled) {
        listener();
        return { dispose: () => undefined };
      }
      listeners.push(listener);
      return {
        dispose: () => {
          listeners = listeners.filter((l) => l !== listener);
        },
      };
    },
  };

  return {
    token,
    cancel() {
      if (cancelled) return;
      cancelled = true;
      for (const listener of listeners) {
        try {
          listener();
        } catch {
          // ignore
        }
      }
      listeners = [];
    },
    dispose() {
      listeners = [];
    },
  };
}

export function generateId(prefix = 'cv'): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function sha256Hex(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function getCurrentPlatform(): PlatformId {
  if (process.platform === 'win32') return 'win32';
  if (process.platform === 'darwin') return 'darwin';
  if (process.platform === 'linux') return 'linux';
  return 'unsupported';
}

export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label = 'Operation',
): Promise<T> {
  if (timeoutMs <= 0) return promise;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
