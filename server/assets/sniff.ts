// OWNER: S17 web-images. Magic-byte sniffing and cheap dimension checks. The Content-Type the
// client sends is never trusted: what we store and serve is what the bytes say.

export type ImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
export const ALLOWED_IMAGE_MIMES: readonly ImageMime[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** Largest side and pixel count we accept (guards clients against decompression bombs). */
export const MAX_IMAGE_SIDE = 20_000;
export const MAX_IMAGE_PIXELS = 60_000_000;

const ascii = (b: Buffer, at: number, s: string): boolean => b.length >= at + s.length && b.toString('latin1', at, at + s.length) === s;

/** The image type the bytes really are, or null for anything else (SVG, HTML, PDF, …). */
export function sniffImageMime(b: Buffer): ImageMime | null {
  if (b.length >= 24 && b[0] === 0x89 && ascii(b, 1, 'PNG\r\n\x1a\n') && ascii(b, 12, 'IHDR')) return 'image/png';
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 10 && (ascii(b, 0, 'GIF87a') || ascii(b, 0, 'GIF89a'))) return 'image/gif';
  if (b.length >= 16 && ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP') && (ascii(b, 12, 'VP8 ') || ascii(b, 12, 'VP8L') || ascii(b, 12, 'VP8X'))) return 'image/webp';
  return null;
}

/** Width and height when the header is readable; null when unknown. */
export function imageSize(b: Buffer, mime: ImageMime): { width: number; height: number } | null {
  try {
    switch (mime) {
      case 'image/png':
        return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
      case 'image/gif':
        return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
      case 'image/webp':
        if (ascii(b, 12, 'VP8X') && b.length >= 30) {
          return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
        }
        if (ascii(b, 12, 'VP8L') && b.length >= 25) {
          const bits = b.readUInt32LE(21);
          return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
        }
        if (ascii(b, 12, 'VP8 ') && b.length >= 30) {
          return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
        }
        return null;
      case 'image/jpeg': {
        // Walk segments to the first start-of-frame marker.
        let i = 2;
        while (i + 9 < b.length) {
          if (b[i] !== 0xff) { i += 1; continue; }
          const m = b[i + 1];
          if (m === 0xff) { i += 1; continue; }
          if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
          const len = b.readUInt16BE(i + 2);
          const sof = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
          if (sof) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
          if (len < 2) return null;
          i += 2 + len;
        }
        return null;
      }
    }
  } catch {
    return null;
  }
}

/** True when the (known) dimensions are within limits. Unknown dimensions pass. */
export function dimensionsOk(size: { width: number; height: number } | null): boolean {
  if (!size) return true;
  const { width, height } = size;
  if (width < 1 || height < 1) return false;
  return width <= MAX_IMAGE_SIDE && height <= MAX_IMAGE_SIDE && width * height <= MAX_IMAGE_PIXELS;
}
