import path from 'node:path';
import {
  CaptureBlock,
  CaptureDocument,
  SensitiveFindingSummary,
} from '@clipverse/content-model';

export interface SecretRule {
  id: string;
  label: string;
  severity: 'low' | 'medium' | 'high';
  pattern: RegExp;
}

export interface SecretMatch {
  ruleId: string;
  label: string;
  severity: 'low' | 'medium' | 'high';
  blockId: string;
  start: number;
  end: number;
  maskedPreview: string;
}

export interface SecretScanResult {
  hasSensitiveContent: boolean;
  findings: SecretMatch[];
  summaries: SensitiveFindingSummary[];
}

export const DEFAULT_SECRET_RULES: SecretRule[] = [
  {
    id: 'aws-access-key',
    label: 'AWS Access Key ID',
    severity: 'high',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    id: 'github-token',
    label: 'GitHub Token',
    severity: 'high',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b/g,
  },
  {
    id: 'openai-api-key',
    label: 'API Key (sk-*)',
    severity: 'high',
    pattern: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    id: 'slack-token',
    label: 'Slack Token',
    severity: 'high',
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
  },
  {
    id: 'private-key-pem',
    label: 'Private Key Block',
    severity: 'high',
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
  },
  {
    id: 'jwt-token',
    label: 'JSON Web Token',
    severity: 'medium',
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  },
  {
    id: 'connection-string',
    label: 'Database Connection String with Credentials',
    severity: 'high',
    pattern: /\b(?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis|amqp|mssql):\/\/[^:\s]+:[^@\s]+@[^\s]+/gi,
  },
  {
    id: 'generic-secret-assignment',
    label: 'Hardcoded Secret/Password Assignment',
    severity: 'medium',
    pattern: /\b(?:password|passwd|secret|api_key|apikey|access_token|auth_token|client_secret)\s*[:=]\s*["']?[^\s"']{8,}["']?/gi,
  },
];

export function maskSecretValue(value: string): string {
  if (value.length <= 8) {
    return '***REDACTED***';
  }
  const head = value.slice(0, 4);
  const tail = value.slice(-3);
  return `${head}…${tail}`;
}

function scanTextForSecrets(
  text: string,
  blockId: string,
  rules: SecretRule[],
): SecretMatch[] {
  const matches: SecretMatch[] = [];
  for (const rule of rules) {
    const regex = new RegExp(rule.pattern.source, rule.pattern.flags);
    let m: RegExpExecArray | null;
    while ((m = regex.exec(text)) !== null) {
      const value = m[0];
      matches.push({
        ruleId: rule.id,
        label: rule.label,
        severity: rule.severity,
        blockId,
        start: m.index,
        end: m.index + value.length,
        maskedPreview: maskSecretValue(value),
      });
      if (value.length === 0) {
        regex.lastIndex += 1;
      }
    }
  }
  return matches;
}

function redactText(text: string, rules: SecretRule[]): string {
  let result = text;
  for (const rule of rules) {
    const regex = new RegExp(rule.pattern.source, rule.pattern.flags);
    result = result.replace(regex, (match) => `[REDACTED:${rule.id}:${maskSecretValue(match)}]`);
  }
  return result;
}

export function scanDocumentForSecrets(
  doc: CaptureDocument,
  rules: SecretRule[] = DEFAULT_SECRET_RULES,
): SecretScanResult {
  const findings: SecretMatch[] = [];

  for (const block of doc.blocks) {
    if (block.type === 'text' || block.type === 'heading' || block.type === 'link') {
      findings.push(...scanTextForSecrets(block.text, block.id, rules));
    } else if (block.type === 'code') {
      findings.push(...scanTextForSecrets(block.code, block.id, rules));
    } else if (block.type === 'diagram' && block.source) {
      findings.push(...scanTextForSecrets(block.source, block.id, rules));
    } else if (block.type === 'table') {
      const joined = [
        block.headers.join(' '),
        ...block.rows.map((r) => r.map((c) => c.text).join(' ')),
      ].join('\n');
      findings.push(...scanTextForSecrets(joined, block.id, rules));
    } else if (block.type === 'list') {
      const joined = block.items.map((i) => i.text).join('\n');
      findings.push(...scanTextForSecrets(joined, block.id, rules));
    } else if (block.type === 'unknown' && block.rawText) {
      findings.push(...scanTextForSecrets(block.rawText, block.id, rules));
    }
  }

  const summaries: SensitiveFindingSummary[] = findings.map((f) => ({
    ruleId: f.ruleId,
    label: f.label,
    severity: f.severity,
    blockId: f.blockId,
    maskedPreview: f.maskedPreview,
  }));

  return {
    hasSensitiveContent: findings.length > 0,
    findings,
    summaries,
  };
}

export function redactCaptureDocument(
  doc: CaptureDocument,
  rules: SecretRule[] = DEFAULT_SECRET_RULES,
): { redactedDocument: CaptureDocument; scan: SecretScanResult } {
  const scan = scanDocumentForSecrets(doc, rules);
  if (!scan.hasSensitiveContent) {
    return { redactedDocument: doc, scan };
  }

  const redactedBlocks: CaptureBlock[] = doc.blocks.map((block) => {
    switch (block.type) {
      case 'text':
      case 'heading':
      case 'link':
        return { ...block, text: redactText(block.text, rules) };
      case 'code':
        return { ...block, code: redactText(block.code, rules) };
      case 'diagram':
        return block.source ? { ...block, source: redactText(block.source, rules) } : block;
      case 'table':
        return {
          ...block,
          headers: block.headers.map((h) => redactText(h, rules)),
          rows: block.rows.map((row) =>
            row.map((cell) => ({ ...cell, text: redactText(cell.text, rules) })),
          ),
        };
      case 'list':
        return {
          ...block,
          items: block.items.map((item) => ({ ...item, text: redactText(item.text, rules) })),
        };
      case 'unknown':
        return block.rawText ? { ...block, rawText: redactText(block.rawText, rules) } : block;
      default:
        return block;
    }
  });

  return {
    redactedDocument: {
      ...doc,
      blocks: redactedBlocks,
      sensitiveFindings: scan.summaries,
    },
    scan,
  };
}

export function isPathWithinDirectory(targetPath: string, baseDir: string): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedBase = path.resolve(baseDir);
  const rel = path.relative(resolvedBase, resolvedTarget);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function validateCaptureByteSize(byteLength: number, maxBytes = 25 * 1024 * 1024): void {
  if (byteLength > maxBytes) {
    throw new Error(
      `Capture size (${(byteLength / (1024 * 1024)).toFixed(2)} MB) exceeds maximum allowed limit (${(
        maxBytes /
        (1024 * 1024)
      ).toFixed(2)} MB).`,
    );
  }
}
