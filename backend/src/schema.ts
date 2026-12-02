import { z } from 'zod';

export const CATEGORIES = [
  'identity', 'contact', 'financial', 'credential', 'vehicle',
  'affiliation', 'location', 'activity',
  'screen', 'document', 'reflection',
  'face', 'distinctive_feature', 'other',
] as const;

const level = z.enum(['low', 'medium', 'high']);

/** Shape the model is asked to produce. Kept loose (plain number array) because strict structured outputs don't support tuples. */
export const AiRisk = z.object({
  id: z.string(),
  category: z.enum(CATEGORIES),
  title: z.string(),
  description: z.string().describe('Only what is directly visible, without values or conclusions'),
  mayReveal: z.string().describe('What it could imply, phrased as a possibility, never as fact'),
  severity: level.describe('Privacy impact if posted'),
  confidence: level.describe('How sure the item is really there: high = clearly visible; medium = partial or small; low = faint or unclear'),
  bbox: z.array(z.number()).describe('[left, top, right, bottom] in pixels of this image, origin top-left'),
  recommendation: z.string(),
});
export const AiOutput = z.object({ risks: z.array(AiRisk) });

const unit = z.number().min(0).max(1);

/**
 * Pixel bbox from the model -> [0, 1] fractions of the image (pass width/height = 1 for input that is already fractional).
 * Repairs common model slips (slight overshoot past the edge, swapped corners) so a real detection
 * isn't thrown away over a coordinate mistake. Anything still invalid (e.g. zero area) fails Risk validation.
 */
export function normalizeBbox(bbox: number[], width = 1, height = 1): number[] {
  if (bbox.length !== 4 || !bbox.every(Number.isFinite)) return bbox;
  const [a, b, c, d] = bbox.map((v, i) => Math.min(1, Math.max(0, v / (i % 2 ? height : width))));
  return [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
}

/** What the API actually returns: bbox must be 4 ordered coordinates in [0, 1]. */
export const Risk = AiRisk.extend({
  bbox: z.tuple([unit, unit, unit, unit])
    .refine(([l, t, r, b]) => l < r && t < b, 'bbox must satisfy left < right and top < bottom'),
});
/** Boxes above this share of the image are returned for review instead of being trusted. */
export const LARGE_AREA = 0.35;
/** A low-severity box this large is a whole-scene impression, not something redaction can act on. */
export const SCENE_AREA = 0.9;

/** A validated risk plus server-side review flags; this is what the frontend receives. */
export const Finding = Risk.extend({ largeArea: z.boolean() });
export const AnalyzeResponse = z.object({ risks: z.array(Finding) });

export type Risk = z.infer<typeof Risk>;
export type Finding = z.infer<typeof Finding>;
export type AnalyzeResponse = z.infer<typeof AnalyzeResponse>;

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** Accepts a data URL or bare base64; returns a data URL whose MIME is taken from the bytes, not the client's claim. */
export function parseImagePayload(input: unknown): { dataUrl: string; width: number; height: number } | { error: string } {
  if (typeof input !== 'string' || input.length === 0) return { error: 'image is required' };
  const b64 = input.replace(/^data:image\/(jpeg|png);base64,/, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return { error: 'image must be base64 or a JPEG/PNG data URL' };
  const bytes = Buffer.from(b64, 'base64');
  if (bytes.length > MAX_IMAGE_BYTES) return { error: 'image is larger than 10 MB' };
  const mime = bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'image/jpeg'
    : bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png'
    : null;
  if (!mime) return { error: 'image must be a JPEG or PNG' };
  const size = imageSize(bytes);
  if (!size) return { error: 'image dimensions could not be read' };
  return { dataUrl: `data:${mime};base64,${b64}`, ...size };
}

/** Pixel size from the PNG IHDR or the JPEG start-of-frame header; null if not found. */
export function imageSize(buf: Buffer): { width: number; height: number } | null {
  let size = null;
  if (buf[0] === 0x89) size = buf.length >= 24 ? { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) } : null;
  else {
    // Walk JPEG segments; SOF0-15 except DHT (C4), JPG (C8) and DAC (CC) carry the frame size.
    for (let i = 2; i + 9 < buf.length; ) {
      if (buf[i] !== 0xff) return null;
      const marker = buf[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        size = { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
        break;
      }
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  return size && size.width > 0 && size.height > 0 ? size : null;
}
