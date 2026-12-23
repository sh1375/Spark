// Manager publishes only the internal service name and public CA.

export async function scanDocument(bytes: Uint8Array, ext: string) {
  let client: Deno.HttpClient | undefined;
  try {
    const { host, ca } = JSON.parse(await Deno.readTextFile("/home/deno/functions/main/scanner.json"));
    if (!/^spark-scan-[0-9]{1,16}$/.test(host)) return "unavailable";
    client = Deno.createHttpClient({ caCerts: [ca] });
    const response = await fetch('https://' + host + ':9443/' + encodeURIComponent(ext), {
      client,
      method: 'POST',
      body: bytes,
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    });
    if (response.status === 422) return 'reject';
    if (response.status !== 200) return 'unavailable';
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hex = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('');
    return (await response.text()) === ext + ':' + hex ? 'clean' : 'unavailable';
  } catch {
    return 'unavailable';
  } finally {
    client?.close();
  }
}
