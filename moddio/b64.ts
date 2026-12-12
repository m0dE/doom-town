/**
 * Base64 for the moddio port, in plain JS: the sim realm has no atob/btoa it can rely on,
 * and the worker hands render data to the page as JSON, where a typed array would turn into
 * an object of numbered keys. So every Int32Array view crosses as a base64 string.
 */
const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const REV = new Uint8Array(128);
for (let i = 0; i < ABC.length; i++) REV[ABC.charCodeAt(i)] = i;

export function encodeBytes(b: Uint8Array): string {
  const parts: string[] = [];
  const CHUNK = 3 * 4096;
  for (let start = 0; start < b.length; start += CHUNK) {
    const end = Math.min(b.length, start + CHUNK);
    let s = '';
    let i = start;
    for (; i + 2 < end; i += 3) {
      const n = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
      s += ABC[n >> 18] + ABC[(n >> 12) & 63] + ABC[(n >> 6) & 63] + ABC[n & 63];
    }
    if (i < end) {
      const rest = end - i;
      const n = (b[i] << 16) | (rest > 1 ? b[i + 1] << 8 : 0);
      s += ABC[n >> 18] + ABC[(n >> 12) & 63] + (rest > 1 ? ABC[(n >> 6) & 63] : '=') + '=';
    }
    parts.push(s);
  }
  return parts.join('');
}

export function decodeBytes(s: string): Uint8Array {
  let len = s.length;
  while (len > 0 && s.charCodeAt(len - 1) === 61) len--;
  const out = new Uint8Array((len * 3) >> 2);
  let o = 0, i = 0;
  for (; i + 3 < len; i += 4) {
    const n = (REV[s.charCodeAt(i)] << 18) | (REV[s.charCodeAt(i + 1)] << 12) | (REV[s.charCodeAt(i + 2)] << 6) | REV[s.charCodeAt(i + 3)];
    out[o++] = n >> 16; out[o++] = (n >> 8) & 255; out[o++] = n & 255;
  }
  if (i < len) {
    let n = 0;
    for (let k = 0; k < 4; k++) n = (n << 6) | (i + k < len ? REV[s.charCodeAt(i + k)] : 0);
    if (o < out.length) out[o++] = n >> 16;
    if (o < out.length) out[o++] = (n >> 8) & 255;
  }
  return out;
}

export const encodeI32 = (a: Int32Array): string => encodeBytes(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));

export function decodeI32(s: string): Int32Array {
  const b = decodeBytes(s);
  return new Int32Array(b.buffer, 0, b.length >> 2);
}
