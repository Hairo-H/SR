export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

export function parseCssColor(input: string): Rgba | null {
  const value = String(input || '').trim().toLowerCase();
  const rgb = /^rgba?\(\s*(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*(?:,|\/)\s*([\d.]+%?))?\s*\)$/.exec(value);
  if (rgb) {
    const alphaText = rgb[4];
    let alpha = 1;
    if (alphaText !== undefined) alpha = alphaText.endsWith('%') ? Number.parseFloat(alphaText) / 100 : Number.parseFloat(alphaText);
    const channels = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    if (channels.some((n) => !Number.isFinite(n) || n < 0 || n > 255) || !Number.isFinite(alpha)) return null;
    return { r: channels[0], g: channels[1], b: channels[2], a: alpha };
  }
  const hex = /^#([0-9a-f]{3,8})$/.exec(value);
  if (!hex) return null;
  const body = hex[1];
  if (body.length === 3 || body.length === 4) {
    return {
      r: Number.parseInt(body[0] + body[0], 16),
      g: Number.parseInt(body[1] + body[1], 16),
      b: Number.parseInt(body[2] + body[2], 16),
      a: body.length === 4 ? Number.parseInt(body[3] + body[3], 16) / 255 : 1,
    };
  }
  if (body.length === 6 || body.length === 8) {
    return {
      r: Number.parseInt(body.slice(0, 2), 16),
      g: Number.parseInt(body.slice(2, 4), 16),
      b: Number.parseInt(body.slice(4, 6), 16),
      a: body.length === 8 ? Number.parseInt(body.slice(6, 8), 16) / 255 : 1,
    };
  }
  return null;
}

/** A title is treated as "already delivered" grey only when it is low-chroma and mid-light. */
export function isDeliveredGray(color: string): boolean {
  const parsed = parseCssColor(color);
  if (!parsed || parsed.a < 0.5) return false;
  const chroma = Math.max(parsed.r, parsed.g, parsed.b) - Math.min(parsed.r, parsed.g, parsed.b);
  const luminance = 0.2126 * parsed.r + 0.7152 * parsed.g + 0.0722 * parsed.b;
  return chroma <= 24 && luminance >= 108 && luminance <= 228;
}
