// Reviewed deployment policy. Enable optional formats only in coordination
// with private Storage, the content scanner and the organization's owner.
export const MAX_ATTACHMENT = 50 * 1024 * 1024;
const formats: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  txt: 'text/plain',
  wav: 'audio/wav',
  webm: 'audio/webm',
  mp4: 'video/mp4',
};
export const approved = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
export const accept = Object.keys(formats)
  .filter((k) => approved.includes(formats[k]))
  .map((k) => '.' + k)
  .join(',');
export type Failure = 'SIZE' | 'TYPE' | 'CONTENT' | 'ACCESS' | 'NETWORK' | 'STORAGE' | 'MESSAGE' | 'CLEANUP';
export const messages: Record<Failure, string> = {
  SIZE: 'فایل خالی است یا حجم آن بیشتر از ۵۰ مگابایت است.',
  TYPE: 'این نوع فایل مجاز نیست یا پسوند و نوع فایل یکسان نیستند. پسوندهای مجاز: ' + accept,
  CONTENT: 'محتوای فایل خراب است یا با نوع انتخاب‌شده مطابقت ندارد.',
  ACCESS: 'اجازهٔ ارسال پیوست ندارید. نشست و دسترسی خود را بررسی کنید.',
  NETWORK: 'ارتباط قطع شد. پیش از تلاش مجدد، ثبت پیام را بررسی کنید.',
  STORAGE: 'ذخیرهٔ پیوست انجام نشد. دوباره تلاش کنید.',
  MESSAGE: 'پیام ثبت نشد. دوباره تلاش کنید.',
  CLEANUP: 'ثبت پیام ناموفق بود. وضعیت پیوست نیاز به بررسی مجدد دارد.',
};
export function metadata(name: string, type: string, size: number, allowed = approved): Failure | null {
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_ATTACHMENT) return 'SIZE';
  const ext = name.split('.').pop()?.toLowerCase() || '';
  if (
    !name.includes('.') ||
    /[\x00-\x1f/\\\u202a-\u202e\u2066-\u2069]|\.(exe|com|bat|cmd|js|ps1|scr|html?|svg|msi|dll)\./i.test(
      name,
    ) ||
    !allowed.includes(type) ||
    formats[ext] !== type
  )
    return 'TYPE';
  return null;
}
// Validate PNG chunk boundaries and checksums without decompressing untrusted pixels.
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let v = i;
  for (let bit = 0; bit < 8; bit++) v = (v >>> 1) ^ (v & 1 ? 0xedb88320 : 0);
  return v;
});
function chunkCrc(bytes: Uint8Array, start: number, end: number) {
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}
export function contentMatches(b: Uint8Array, type: string): boolean {
  const n = b.length;
  const eq = (i: number, s: string) =>
    i >= 0 && i + s.length <= n && [...s].every((c, j) => b[i + j] === c.charCodeAt(0));
  const view = new DataView(b.buffer, b.byteOffset, n);
  const u32 = (i: number, le = false) => view.getUint32(i, le);
  if (n < 1) return false;
  switch (type) {
    case 'image/png': {
      if (n < 57 || !eq(0, '\x89PNG\r\n\x1a\n') || u32(8) !== 13 || !eq(12, 'IHDR') || !u32(16) || !u32(20))
        return false;
      let data = false;
      for (let i = 8, count = 0; i + 12 <= n && count++ < 65536;) {
        const len = u32(i);
        if (i + 12 + len > n || chunkCrc(b, i + 4, i + 8 + len) !== u32(i + 8 + len)) return false;
        if (eq(i + 4, 'IDAT') && len > 0) data = true;
        if (eq(i + 4, 'IEND')) return data && len === 0 && i + 12 === n && u32(i + 8) === 0xae426082;
        i += 12 + len;
      }
      return false;
    }
    case 'image/jpeg': {
      if (n < 24 || !eq(0, '\xff\xd8') || !eq(n - 2, '\xff\xd9')) return false;
      let frame = false;
      for (let i = 2; i + 4 < n && b[i] === 255;) {
        const marker = b[i + 1],
          len = view.getUint16(i + 2);
        if (len < 2 || i + 2 + len > n - 2) return false;
        if ([192, 193, 194].includes(marker) && len >= 11) frame = true;
        if (marker === 218) return frame && len >= 6 && i + 2 + len < n - 2;
        i += 2 + len;
      }
      return false;
    }
    case 'image/gif':
      return (
        n >= 30 &&
        (eq(0, 'GIF87a') || eq(0, 'GIF89a')) &&
        !!view.getUint16(6) &&
        !!view.getUint16(8) &&
        b.indexOf(44, 13) > 0 &&
        b[n - 1] === 59
      );
    case 'image/webp':
      return (
        n >= 26 &&
        eq(0, 'RIFF') &&
        u32(4, true) === n - 8 &&
        eq(8, 'WEBP') &&
        ['VP8 ', 'VP8L', 'VP8X'].some((s) => eq(12, s)) &&
        u32(16, true) <= n - 20
      );
    case 'audio/wav':
      return (
        n > 44 &&
        eq(0, 'RIFF') &&
        u32(4, true) === n - 8 &&
        eq(8, 'WAVEfmt ') &&
        eq(36, 'data') &&
        u32(40, true) === n - 44
      );
    case 'audio/webm': {
      const header = new TextDecoder().decode(b.subarray(0, 65536));
      return (
        eq(0, '\x1aE\xdf\xa3') &&
        header.includes('webm') &&
        header.includes('A_OPUS') &&
        !header.includes('V_VP')
      );
    }
    case 'video/mp4': {
      let media = false,
        moov = false;
      if (n < 32 || !eq(4, 'ftyp')) return false;
      for (let i = 0; i < n;) {
        if (i + 8 > n || u32(i) < 8 || i + u32(i) > n) return false;
        if (eq(i + 4, 'mdat') && u32(i) > 8) media = true;
        if (eq(i + 4, 'moov') && u32(i) > 8) moov = true;
        i += u32(i);
      }
      return media && moov;
    }
    case 'text/plain': {
      try {
        const decoder = new TextDecoder('utf-8', { fatal: true });
        for (let i = 0; i < n; i += 65536) {
          if (
            /[\x00-\x08\x0b\x0c\x0e-\x1f<>]/.test(
              decoder.decode(b.subarray(i, i + 65536), { stream: i + 65536 < n }),
            )
          )
            return false;
        }
        return true;
      } catch {
        return false;
      }
    }
    default:
      return false;
  }
}
