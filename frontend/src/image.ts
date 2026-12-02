export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Decoded pixel cap: a small, highly compressed file can still decode to gigabytes of memory. */
export const MAX_PIXELS = 50_000_000;
// Boxes were placed most accurately at ≤1536 px in testing; 1600–1800 px copies drifted on small items.
const MAX_AI_SIDE = 1536;
const ACCEPTED: Record<string, string> = { 'image/jpeg': 'jpe?g', 'image/png': 'png' };

export interface LoadedImage {
  file: File;
  /** Object URL of the original file, for preview. Revoke when discarded. */
  url: string;
  /** Dimensions after EXIF orientation is applied. */
  width: number;
  height: number;
  /** Orientation-normalized, metadata-free JPEG (≤1536 px, same aspect ratio) re-encoded via canvas; this is what gets sent to the AI. */
  processed: Blob;
  /** Full-resolution, orientation-normalized pixels; the redaction source. Never drawn on directly. */
  bitmap: ImageBitmap;
}

export function disposeImage(img: LoadedImage) {
  URL.revokeObjectURL(img.url);
  img.bitmap.close();
}

/** Returns an error message, or null if the file is an acceptable JPEG/PNG. */
export function validateFile(file: File): string | null {
  // Some drag sources leave file.type empty, so fall back to the extension.
  const typeOk = file.type in ACCEPTED || (!file.type && /\.(jpe?g|png)$/i.test(file.name));
  if (!typeOk) return 'Only JPEG and PNG images are supported.';
  if (file.size === 0) return 'This file is empty.';
  if (file.size > MAX_FILE_BYTES) return `Image is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`;
  return null;
}

/** Fit (w, h) inside maxSide without upscaling. */
export function fitWithin(w: number, h: number, maxSide: number) {
  const scale = Math.min(1, maxSide / Math.max(w, h));
  return { width: Math.round(w * scale), height: Math.round(h * scale) };
}

export async function loadImage(file: File): Promise<LoadedImage> {
  const error = validateFile(file);
  if (error) throw new Error(error);

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('This image could not be read. It may be corrupted.');
  }

  try {
    if (bitmap.width * bitmap.height > MAX_PIXELS) {
      throw new Error(`Image is ${bitmap.width} × ${bitmap.height} pixels; the limit is ${MAX_PIXELS / 1e6} megapixels.`);
    }
    const { width, height } = fitWithin(bitmap.width, bitmap.height, MAX_AI_SIDE);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff'; // JPEG has no alpha; keep transparent PNG areas white, not black
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    const processed = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
    if (!processed) throw new Error('Could not process this image.');
    return { file, url: URL.createObjectURL(file), width: bitmap.width, height: bitmap.height, processed, bitmap };
  } catch (e) {
    bitmap.close();
    throw e;
  }
}

export function formatBytes(n: number) {
  return n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function blobToDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('Could not read the prepared image.'));
    reader.readAsDataURL(blob);
  });
}
