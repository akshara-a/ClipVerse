import sharp, { OverlayOptions } from 'sharp';
import { BoundingBox, sha256Hex } from '@clipverse/shared';

export interface ImageMetadataInfo {
  width: number;
  height: number;
  format: string;
  hasAlpha: boolean;
  isDarkThemeLikely: boolean;
  sha256: string;
}

export interface OcrPreprocessOptions {
  upscaleFactor?: number;
  autoInvertDark?: boolean;
  grayscale?: boolean;
  sharpen?: boolean;
  normalizeContrast?: boolean;
}

export interface StitchResult {
  buffer: Buffer;
  width: number;
  height: number;
  stitchedFrames: number;
  detectedOverlapsPx: number[];
}

export async function inspectImage(buffer: Buffer): Promise<ImageMetadataInfo> {
  const image = sharp(buffer);
  const meta = await image.metadata();
  const stats = await image.stats();

  const channelMeans = stats.channels.slice(0, 3).map((c) => c.mean);
  const avgLuminance =
    channelMeans.length > 0
      ? channelMeans.reduce((sum, v) => sum + v, 0) / channelMeans.length
      : 128;

  return {
    width: meta.width ?? 0,
    height: meta.height ?? 0,
    format: meta.format ?? 'unknown',
    hasAlpha: Boolean(meta.hasAlpha),
    isDarkThemeLikely: avgLuminance < 110,
    sha256: sha256Hex(buffer),
  };
}

export async function cropImage(buffer: Buffer, region: BoundingBox): Promise<Buffer> {
  const meta = await sharp(buffer).metadata();
  const imgW = meta.width ?? 0;
  const imgH = meta.height ?? 0;

  const left = Math.max(0, Math.min(Math.round(region.x), Math.max(0, imgW - 1)));
  const top = Math.max(0, Math.min(Math.round(region.y), Math.max(0, imgH - 1)));
  const width = Math.max(1, Math.min(Math.round(region.width), imgW - left));
  const height = Math.max(1, Math.min(Math.round(region.height), imgH - top));

  return sharp(buffer).extract({ left, top, width, height }).png().toBuffer();
}

export async function convertImageFormat(
  buffer: Buffer,
  target: 'png' | 'jpeg' | 'webp',
  quality = 90,
): Promise<Buffer> {
  const instance = sharp(buffer);
  if (target === 'png') {
    return instance.png().toBuffer();
  }
  if (target === 'jpeg') {
    return instance.flatten({ background: '#ffffff' }).jpeg({ quality }).toBuffer();
  }
  return instance.webp({ quality }).toBuffer();
}

export async function preprocessForOcr(
  buffer: Buffer,
  options: OcrPreprocessOptions = {},
): Promise<{ buffer: Buffer; inverted: boolean; width: number; height: number }> {
  const {
    upscaleFactor = 2,
    autoInvertDark = true,
    grayscale = true,
    sharpen = true,
    normalizeContrast = true,
  } = options;

  const info = await inspectImage(buffer);
  let pipeline = sharp(buffer);

  if (grayscale) {
    pipeline = pipeline.grayscale();
  }

  let inverted = false;
  if (autoInvertDark && info.isDarkThemeLikely) {
    pipeline = pipeline.negate({ alpha: false });
    inverted = true;
  }

  if (normalizeContrast) {
    pipeline = pipeline.normalize();
  }

  if (upscaleFactor > 1 && info.width > 0 && info.height > 0) {
    const targetWidth = Math.min(Math.round(info.width * upscaleFactor), 6000);
    pipeline = pipeline.resize({ width: targetWidth, kernel: sharp.kernel.lanczos3 });
  }

  if (sharpen) {
    pipeline = pipeline.sharpen();
  }

  const out = await pipeline.png().toBuffer({ resolveWithObject: true });
  return {
    buffer: out.data,
    inverted,
    width: out.info.width,
    height: out.info.height,
  };
}

export async function findVerticalOverlap(
  topImg: Buffer,
  bottomImg: Buffer,
  maxOverlapPx = 300,
): Promise<number> {
  const topRaw = await sharp(topImg).grayscale().raw().toBuffer({ resolveWithObject: true });
  const botRaw = await sharp(bottomImg).grayscale().raw().toBuffer({ resolveWithObject: true });

  const width = Math.min(topRaw.info.width, botRaw.info.width);
  if (width === 0 || topRaw.info.height < 16 || botRaw.info.height < 16) return 0;

  const searchLimit = Math.min(
    maxOverlapPx,
    Math.floor(topRaw.info.height * 0.6),
    Math.floor(botRaw.info.height * 0.6),
  );

  let bestOverlap = 0;
  let bestScore = Infinity;

  for (let overlap = 16; overlap <= searchLimit; overlap += 4) {
    let diffSum = 0;
    let samples = 0;
    const topStartRow = topRaw.info.height - overlap;

    for (let r = 0; r < overlap; r += 2) {
      const topRowOffset = (topStartRow + r) * topRaw.info.width;
      const botRowOffset = r * botRaw.info.width;
      for (let x = 0; x < width; x += 4) {
        const a = topRaw.data[topRowOffset + x] ?? 0;
        const b = botRaw.data[botRowOffset + x] ?? 0;
        diffSum += Math.abs(a - b);
        samples += 1;
      }
    }

    const mse = samples > 0 ? diffSum / samples : Infinity;
    if (mse < bestScore) {
      bestScore = mse;
      bestOverlap = overlap;
    }
  }

  return bestScore < 12 ? bestOverlap : 0;
}

export async function stitchImagesVertically(
  frames: Buffer[],
  maxOverlapPx = 300,
): Promise<StitchResult> {
  if (frames.length === 0) {
    throw new Error('Cannot stitch zero image frames.');
  }
  const first = frames[0]!;
  if (frames.length === 1) {
    const meta = await sharp(first).metadata();
    return {
      buffer: first,
      width: meta.width ?? 0,
      height: meta.height ?? 0,
      stitchedFrames: 1,
      detectedOverlapsPx: [],
    };
  }

  const metas = await Promise.all(frames.map((f) => sharp(f).metadata()));
  const targetWidth = Math.max(...metas.map((m) => m.width ?? 0));
  const overlaps: number[] = [];
  const crops: Array<{ buffer: Buffer; height: number }> = [];

  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i]!;
    const h = metas[i]?.height ?? 0;
    if (i === 0) {
      crops.push({ buffer: frame, height: h });
      continue;
    }
    const prev = frames[i - 1]!;
    const overlap = await findVerticalOverlap(prev, frame, maxOverlapPx);
    overlaps.push(overlap);

    if (overlap > 0 && h > overlap) {
      const cropped = await sharp(frame)
        .extract({ left: 0, top: overlap, width: metas[i]?.width ?? targetWidth, height: h - overlap })
        .png()
        .toBuffer();
      crops.push({ buffer: cropped, height: h - overlap });
    } else {
      crops.push({ buffer: frame, height: h });
    }
  }

  const totalHeight = crops.reduce((sum, c) => sum + c.height, 0);
  let currentTop = 0;
  const composites: OverlayOptions[] = [];

  for (const item of crops) {
    composites.push({ input: item.buffer, top: currentTop, left: 0 });
    currentTop += item.height;
  }

  const stitched = await sharp({
    create: {
      width: Math.max(1, targetWidth),
      height: Math.max(1, totalHeight),
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite(composites)
    .png()
    .toBuffer();

  return {
    buffer: stitched,
    width: targetWidth,
    height: totalHeight,
    stitchedFrames: frames.length,
    detectedOverlapsPx: overlaps,
  };
}

export function deduplicateImages(buffers: Buffer[]): Buffer[] {
  const seen = new Set<string>();
  const unique: Buffer[] = [];
  for (const buf of buffers) {
    const hash = sha256Hex(buf);
    if (!seen.has(hash)) {
      seen.add(hash);
      unique.push(buf);
    }
  }
  return unique;
}
