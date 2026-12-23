// Fixed loopback endpoint in the Edge network namespace. No external URL,
// redirects, proxy configuration, credentials or filenames from the request.
export async function scanDocument(bytes: Uint8Array, ext: string) {
  try {
    const response = await fetch('https://127.0.0.1:9443/' + encodeURIComponent(ext), {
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
  }
}
