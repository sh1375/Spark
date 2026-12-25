import { MAX_BACKUP_JSON_BYTES, MAX_WORKBOOK_BYTES } from './fileResourceLimits';

export type BackupPayloadFormat = 'json' | 'xlsx';
// Fixed versioned binary envelope. Its header (including type, salt and IV)
// is authenticated as additional data; the iteration count is fixed by v1.
const MAGIC = new TextEncoder().encode('SPARKBK1');
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const SALT_OFFSET = MAGIC.byteLength + 1;
const IV_OFFSET = SALT_OFFSET + SALT_BYTES;
const HEADER_BYTES = IV_OFFSET + IV_BYTES;
const ITERATIONS = 600_000;
export const MAX_ENCRYPTED_BACKUP_BYTES = MAX_BACKUP_JSON_BYTES + HEADER_BYTES + TAG_BYTES;

function cryptoApi(): Crypto {
  if (!globalThis.crypto?.subtle || !globalThis.crypto.getRandomValues) {
    throw new Error('رمزنگاری پشتیبان فقط در مرورگر دارای اتصال امن HTTPS در دسترس است.');
  }
  return globalThis.crypto;
}

export function validBackupPassword(password: string): boolean {
  return Array.from(password).length >= 12 && new TextEncoder().encode(password).byteLength <= 1024;
}

async function deriveKey(password: string, salt: ArrayBuffer, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  const api = cryptoApi();
  const encoded = new TextEncoder().encode(password);
  if (!encoded.byteLength || encoded.byteLength > 1024) throw new Error('رمز پشتیبان معتبر نیست.');
  try {
    const material = await api.subtle.importKey('raw', encoded, 'PBKDF2', false, ['deriveKey']);
    return await api.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
      material, { name: 'AES-GCM', length: 256 }, false, [usage],
    );
  } finally { encoded.fill(0); }
}

function payloadLimit(format: BackupPayloadFormat): number {
  return format === 'json' ? MAX_BACKUP_JSON_BYTES : MAX_WORKBOOK_BYTES;
}

export async function encryptBackup(data: ArrayBuffer, format: BackupPayloadFormat, password: string): Promise<Blob> {
  if (!validBackupPassword(password)) throw new Error('رمز پشتیبان باید حداقل ۱۲ کاراکتر باشد.');
  if (data.byteLength < 1 || data.byteLength > payloadLimit(format)) {
    throw new Error('حجم پشتیبان بیشتر از سقف بازیابی سامانه است. تعداد جداول انتخابی را کم کنید.');
  }
  const api = cryptoApi();
  const header = new Uint8Array(HEADER_BYTES);
  header.set(MAGIC, 0);
  header[MAGIC.byteLength] = format === 'json' ? 1 : 2;
  api.getRandomValues(header.subarray(SALT_OFFSET, IV_OFFSET));
  api.getRandomValues(header.subarray(IV_OFFSET));
  const key = await deriveKey(password, header.slice(SALT_OFFSET, IV_OFFSET).buffer as ArrayBuffer, 'encrypt');
  const ciphertext = await api.subtle.encrypt({
    name: 'AES-GCM', iv: header.slice(IV_OFFSET), additionalData: header, tagLength: 128,
  }, key, data);
  return new Blob([header, ciphertext], { type: 'application/octet-stream' });
}

export async function decryptBackup(input: ArrayBuffer, password: string): Promise<{ format: BackupPayloadFormat; data: ArrayBuffer }> {
  if (input.byteLength <= HEADER_BYTES + TAG_BYTES || input.byteLength > MAX_ENCRYPTED_BACKUP_BYTES) {
    throw new Error('اندازه فایل پشتیبان رمزگذاری‌شده معتبر نیست.');
  }
  const header = new Uint8Array(input.slice(0, HEADER_BYTES));
  if (!MAGIC.every((value, index) => header[index] === value)) throw new Error('نسخه فایل پشتیبان معتبر نیست.');
  const formatId = header[MAGIC.byteLength];
  if (formatId !== 1 && formatId !== 2) throw new Error('فرمت پشتیبان رمزگذاری‌شده معتبر نیست.');
  const format: BackupPayloadFormat = formatId === 1 ? 'json' : 'xlsx';
  if (input.byteLength - HEADER_BYTES - TAG_BYTES > payloadLimit(format)) {
    throw new Error('حجم پشتیبان بیشتر از سقف بازیابی سامانه است.');
  }
  const api = cryptoApi();
  const key = await deriveKey(password, header.slice(SALT_OFFSET, IV_OFFSET).buffer as ArrayBuffer, 'decrypt');
  let data: ArrayBuffer;
  try {
    data = await api.subtle.decrypt({
      name: 'AES-GCM', iv: header.slice(IV_OFFSET), additionalData: header, tagLength: 128,
    }, key, input.slice(HEADER_BYTES));
  } catch {
    throw new Error('رمز پشتیبان اشتباه است یا فایل تغییر کرده است.');
  }
  return { format, data };
}
