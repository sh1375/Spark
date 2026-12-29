import { avatarDimensions } from "./avatarDimensions.ts";

// Reviewed deployment policy. Enable optional formats only in coordination
// with private Storage, the content scanner and the organization's owner.
export const MAX_ATTACHMENT = 50 * 1024 * 1024;
export const documents: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
  ppt: 'application/vnd.ms-powerpoint',
  csv: 'text/csv',
  rtf: 'application/rtf',
  zip: 'application/zip',
  rar: 'application/vnd.rar',
  gz: 'application/gzip',
  tar: 'application/x-tar',
  bz2: 'application/x-bzip2',
  xz: 'application/x-xz',
  txt: 'text/plain',
  '7z': 'application/x-7z-compressed',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  'tar.gz': 'application/gzip',
};
export const extension = (name: string) =>
  name.toLowerCase().endsWith('.tar.gz') ? 'tar.gz' : name.toLowerCase().split('.').pop() || '';
export function canonical(name: string, declared: string) {
  const ext = extension(name);
  if (!Object.prototype.hasOwnProperty.call(formats, ext)) return '';
  const mime = formats[ext];
  declared = declared.split(';')[0].trim().toLowerCase();
  const alias: Record<string, string[]> = {
    csv: ['text/plain', 'application/vnd.ms-excel'],
    rtf: ['text/rtf'],
    zip: ['application/x-zip-compressed', 'application/x-zip'],
    bz2: ['application/x-bzip'],
    xls: ['application/x-msexcel'],
    doc: ['application/vnd.ms-word'],
    ppt: ['application/mspowerpoint'],
    rar: ['application/x-rar-compressed', 'application/x-rar'],
    gz: ['application/x-gzip'],
    'tar.gz': ['application/x-gzip', 'application/x-tar'],
    jpg: ['image/jpg'],
    jpeg: ['image/jpg'],
  };
  const zip = ['docx', 'pptx', 'xlsx', 'odt', 'ods', 'odp'].includes(ext) && declared === 'application/zip';
  return !declared ||
    declared === 'application/octet-stream' ||
    declared === mime ||
    alias[ext]?.includes(declared) ||
    zip
    ? mime
    : '';
}
const formats: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  ...documents,
  wav: 'audio/wav',
  webm: 'audio/webm',
  mp4: 'video/mp4',
};
export const approved = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', ...Object.values(documents)];
export const accept = Object.keys(formats)
  .filter((k) => approved.includes(formats[k]))
  .map((k) => '.' + k)
  .join(',');
export type Failure =
  | 'DISABLED'
  | 'STOPPED'
  | 'DESTINATION'
  | 'KIND'
  | 'ENCRYPTED'
  | 'DATABASE'
  | 'STALE'
  | 'INVALID'
  | 'UNKNOWN'
  | 'POLICY'
  | 'QUOTA'
  | 'BUSY'
  | 'CANCEL'
  | 'SCANNER'
  | 'SIZE'
  | 'TYPE'
  | 'CONTENT'
  | 'FORMAT'
  | 'MALWARE'
  | 'SCAN_LIMIT'
  | 'ARCHIVE_CONTENT'
  | 'ENCRYPTED_CONTENT'
  | 'UNAVAILABLE'
  | 'ACCESS'
  | 'NETWORK'
  | 'STORAGE'
  | 'MESSAGE'
  | 'CLEANUP';
export const messages: Record<Failure, string> = {
  DISABLED: 'طبق سیاست امنیتی مدیر سامانه، در حال حاضر امکان ارسال فایل و پیوست وجود ندارد.',
  STOPPED: 'توقف اضطراری پیوست‌ها فعال است. ارسال و دریافت فایل موقتاً متوقف شده است.',
  DESTINATION: 'ارسال پیوست در این گفتگو مجاز نیست.',
  KIND: 'نوع فایل در سیاست این گفتگو مجاز نیست.',
  ENCRYPTED: 'مجوز ارسال آرشیو رمزدار ندارید.',
  DATABASE: 'سرویس تنظیمات پیوست‌ها آماده نیست. لطفاً بعداً تلاش کنید.',
  STALE: 'سیاست پیوست‌ها تغییر کرده است. تنظیمات را دوباره بارگذاری کنید.',
  INVALID: 'مقادیر تنظیمات معتبر نیست.',
  UNKNOWN: 'در حال بررسی مجوز ارسال پیوست…',
  POLICY: 'ارسال پیوست برای این مقصد، نوع یا حجم فایل مجاز نیست. مجوز آرشیو رمزدار را نیز بررسی کنید.',
  QUOTA: 'سهمیهٔ تعداد یا حجم ارسال تکمیل شده است.',
  BUSY: 'ظرفیت بررسی تکمیل است یا درخواست تکراری است. کمی بعد تلاش کنید.',
  CANCEL: 'ارسال پیوست لغو شد.',
  SCANNER: 'سرویس بررسی امنیت فایل موقتاً در دسترس نیست. لطفاً بعداً تلاش کنید.',
  SIZE: 'فایل خالی است یا حجم آن بیشتر از سقف مجاز است.',
  TYPE: 'فرمت فایل مجاز نیست یا پسوند آن با نوع فایل سازگار نیست.',
  CONTENT: 'فایل در بررسی امنیتی رد شد؛ سرویس علت دقیق را گزارش نکرد. فایل ارسال نشد.',
  FORMAT: 'فرمت، ساختار یا محتوای فایل با نوع اعلام‌شده یا سیاست امنیتی سازگار نیست. فایل ارسال نشد.',
  MALWARE: 'آنتی‌ویروس محتوای آلوده یا مشکوک به بدافزار تشخیص داد. برای حفظ امنیت، ارسال فایل مسدود شد.',
  SCAN_LIMIT: 'فایل از محدودیت‌های بررسی امنیتی (حجم بازشده یا تعداد فایل‌ها) عبور کرده و اسکن کامل ممکن نیست.',
  ARCHIVE_CONTENT: 'آرشیو قابل بررسی کامل نیست. رمز، سالم بودن آرشیو و مجاز بودن محتویات آن را بررسی کنید.',
  ENCRYPTED_CONTENT: 'آنتی‌ویروس محتوای رمزگذاری‌شده و غیرقابل‌بررسی شناسایی کرد. ارسال فایل مسدود شد.',
  UNAVAILABLE: 'سرویس ارسال پیوست موقتاً در دسترس نیست. لطفاً بعداً تلاش کنید.',
  ACCESS: 'اجازهٔ ارسال پیوست ندارید. نشست و دسترسی خود را بررسی کنید.',
  NETWORK: 'ارتباط قطع شد. پیش از تلاش مجدد، ثبت پیام را بررسی کنید.',
  STORAGE: 'ذخیرهٔ پیوست انجام نشد. دوباره تلاش کنید.',
  MESSAGE: 'پیام ثبت نشد. دوباره تلاش کنید.',
  CLEANUP: 'ثبت پیام ناموفق بود. وضعیت پیوست نیاز به بررسی مجدد دارد.',
};
export function metadata(name: string, type: string, size: number, allowed = approved): Failure | null {
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_ATTACHMENT) return 'SIZE';
  const ext = extension(name);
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
// Limit image canvas sizes before content scanning; the scanner remains mandatory.
const MAX_IMAGE_DIMENSION = 8192;
const MAX_IMAGE_PIXELS = 40_000_000;
function imageDimensionsAllowed(bytes: Uint8Array, mime: string): boolean {
  let dimensions: [number, number] | null;
  switch (mime) {
    case 'image/png': dimensions = avatarDimensions(bytes, 'png'); break;
    case 'image/jpeg': dimensions = avatarDimensions(bytes, 'jpg'); break;
    case 'image/webp': dimensions = avatarDimensions(bytes, 'webp'); break;
    case 'image/gif': {
      if (bytes.length < 10) return false;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      dimensions = [view.getUint16(6, true), view.getUint16(8, true)];
      break;
    }
    default: return true;
  }
  return dimensions !== null && dimensions.every(n => n > 0 && n <= MAX_IMAGE_DIMENSION)
    && dimensions[0] * dimensions[1] <= MAX_IMAGE_PIXELS;
}
export function contentMatches(b: Uint8Array, type: string): boolean {
  const n = b.length;
  const eq = (i: number, s: string) =>
    i >= 0 && i + s.length <= n && [...s].every((c, j) => b[i + j] === c.charCodeAt(0));
  const view = new DataView(b.buffer, b.byteOffset, n);
  const u32 = (i: number, le = false) => view.getUint32(i, le);
  if (n < 1 || !imageDimensionsAllowed(b, type)) return false;
  if (Object.values(documents).includes(type)) {
    if (type === 'application/pdf') return eq(0, '%PDF-');
    if (['application/msword', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint'].includes(type))
      return eq(0, '\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1');
    if (type.includes('openxmlformats') || type.includes('opendocument') || type === 'application/zip')
      return eq(0, 'PK\x03\x04');
    if (type === 'text/csv' || type === 'text/plain') return !eq(0, 'MZ') && !b.includes(0);
    if (type === 'application/rtf') return eq(0, '{\\rtf');
    if (type === documents.rar) return eq(0, 'Rar!\x1a\x07');
    if (type === documents['7z']) return eq(0, '7z\xbc\xaf\x27\x1c');
    if (type === documents.gz) return eq(0, '\x1f\x8b');
    if (type === documents.tar) return eq(257, 'ustar');
    if (type === documents.bz2) return eq(0, 'BZh');
    if (type === documents.xz) return eq(0, '\xfd7zXZ\x00');
    return false;
  }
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
