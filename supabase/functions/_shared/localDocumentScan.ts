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
export interface ScannerProvider {
  inspect(bytes: Uint8Array, ext: string, locked: boolean): Promise<Proof | 'reject' | 'unavailable'>;
}
export async function attachmentDigest(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('');
}
const local: ScannerProvider = {
  async inspect(bytes, ext, locked) {
    let client: Deno.HttpClient | undefined;
    try {
      const { host, ca } = JSON.parse(await Deno.readTextFile('/home/deno/functions/main/scanner.json'));
      if (!/^spark-scan-[0-9]{1,16}$/.test(host)) return 'unavailable';
      client = Deno.createHttpClient({ caCerts: [ca] });
      const response = await fetch('https://' + host + ':9443/' + encodeURIComponent(ext), {
        client,
        method: 'POST',
        headers: { 'X-Spark-Envelope': locked ? '1' : '0' },
        body: bytes,
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
      });
      if (response.status === 422) return 'reject';
      if (response.status !== 200 || Number(response.headers.get('Content-Length')) > 1024)
        return 'unavailable';
      const proof: Proof = await response.json();
      const age = Date.now() / 1000 - proof.timestamp;
      if (
        proof.status !== 'clean' ||
        proof.engine !== 'ClamAV 1.4.7' ||
        proof.encrypted !== locked ||
        ![proof.daily, proof.main, proof.bytecode, proof.timestamp].every(
          (n) => Number.isSafeInteger(n) && n > 0,
        ) ||
        age < 0 ||
        age >= 604800 ||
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
