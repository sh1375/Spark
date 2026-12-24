// Use the same CA-based HTTPS client as localDocumentScan.
const [port, trusted, other] = Deno.args;
async function request(host: string, ca: string, rejection?: RegExp) {
  const client = Deno.createHttpClient({ caCerts: [await Deno.readTextFile(ca)] });
  try {
    const response = await fetch(`https://${host}:${port}/`, {
      client,
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });
    if (rejection || response.status !== 200 || await response.text() !== 'tls-test') {
      throw new Error('Unexpected HTTPS response');
    }
  } catch (error) {
    if (!rejection || !(error instanceof TypeError) || !rejection.test(error.message + " " + String(error.cause))) throw error;
  } finally {
    client.close();
  }
}
await request('127.0.0.1', trusted);
await request('127.0.0.1', other, /UnknownIssuer|BadSignature|invalid peer certificate:.*signature/i);
await request('localhost', trusted, /NotValidForName|not valid for name|hostname mismatch/i);
