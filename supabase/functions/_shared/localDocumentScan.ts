type Proof = {
  status: 'clean';
  sha256: string;
  engine: string;
  daily: number;
  main: number;
  bytecode: number;
  timestamp: number;
  encrypted: boolean;
};
const rejectionCodes = ['FORMAT', 'MALWARE', 'SCAN_LIMIT', 'ARCHIVE_CONTENT', 'ENCRYPTED_CONTENT', 'CONTENT'] as const;
type RejectionCode = typeof rejectionCodes[number];
type Rejection = { status: 'rejected'; code: RejectionCode };
export interface ScannerProvider {
  inspect(
    bytes: Uint8Array,
    ext: string,
    locked: boolean,
    deadline?: number,
  ): Promise<Proof | Rejection | 'reject' | 'unavailable' | 'busy'>;
}
// Web Crypto and Fetch require an ArrayBuffer-backed view under modern TS.
// Normal uploads already use ArrayBuffer; only shared-buffer views need a copy.
function arrayBufferBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer ? bytes as Uint8Array<ArrayBuffer> : new Uint8Array(bytes);
}
export async function attachmentDigest(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest('SHA-256', arrayBufferBytes(bytes));
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('');
}
// Edge user workers cannot read sibling service files through the virtual FS.
// The root-managed Edge environment carries only the public scanner trust data.
function scannerConfig(): { host: string; ca: string } {
  const host = Deno.env.get('SPARK_SCANNER_HOST');
  const encoded = Deno.env.get('SPARK_SCANNER_CA_B64');
  if (!host || !/^spark-scan-[0-9]{1,16}$/.test(host) ||
      !encoded || encoded.length > 16384) {
    throw new Error('Scanner configuration unavailable');
  }
  const ca = atob(encoded);
  if (!/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\r?\n?$/.test(ca)) {
    throw new Error('Invalid scanner CA');
  }
  return { host, ca };
}

const local: ScannerProvider = {
  async inspect(bytes, ext, locked, deadline = performance.now() + 92_000) {
    let client: Deno.HttpClient | undefined;
    try {
      const { host, ca } = scannerConfig();
      client = Deno.createHttpClient({ caCerts: [ca] });
      const remaining = Math.floor(Math.min(92_000, deadline - performance.now()));
      if (remaining <= 0) return 'unavailable';
      const response = await fetch('https://' + host + ':9443/' + encodeURIComponent(ext), {
        client,
        method: 'POST',
        headers: { 'X-Spark-Envelope': locked ? '1' : '0' },
        body: arrayBufferBytes(bytes),
        redirect: 'error',
        signal: AbortSignal.timeout(remaining),
      });
      if (response.status === 429) return 'busy';
      if (response.status === 422) {
        // Older signed scanner releases return 422 without a body. Do not
        // manufacture a malware verdict or expose any unrecognized detail.
        const length = Number(response.headers.get('Content-Length'));
        if (!(length > 0 && length <= 1024)) return 'reject';
        const payload = await response.json().catch(() => null);
        const code = payload?.code;
        return rejectionCodes.includes(code)
          ? { status: 'rejected', code }
          : 'reject';
      }
      if (response.status !== 200 || Number(response.headers.get('Content-Length')) > 1024)
        return 'unavailable';
      const proof: Proof = await response.json();
      if (
        proof.status !== 'clean' ||
        proof.engine !== 'ClamAV 1.4.7' ||
        proof.encrypted !== locked ||
        ![proof.daily, proof.main, proof.bytecode, proof.timestamp].every(
          (n) => Number.isSafeInteger(n) && n > 0,
        ) ||
        proof.timestamp > Date.now() / 1000 ||
        proof.sha256 !== (await attachmentDigest(locked ? bytes.subarray(1 + bytes[0]) : bytes))
      )
        return 'unavailable';
      return proof;
    } catch {
      return 'unavailable';
    } finally {
      client?.close();
    }
  },
};
export const scanDocument = local.inspect;

// Admission hint only. Publication always requires a fresh, byte-bound proof.
export async function scannerFormats(): Promise<string[] | null> {
  let client: Deno.HttpClient | undefined;
  try {
    const { host, ca } = scannerConfig();
    client = Deno.createHttpClient({ caCerts: [ca] });
    const result = await fetch('https://' + host + ':9443/availability', {
      client,
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });
    if (!result.ok || Number(result.headers.get('Content-Length')) > 1024) return null;
    const list = await result.json();
    return Array.isArray(list) && list.every((x) => typeof x === 'string') ? list : null;
  } catch {
    return null;
  } finally {
    client?.close();
  }
}
