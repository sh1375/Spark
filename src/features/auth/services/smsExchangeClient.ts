/** Staged SMS MFA proof exchange client. No proof/token URL, logs or storage. */
export interface SmsExchangeDependencies {
  getAccessToken(): Promise<string | null>;
  publicApiKey: string;
  request: typeof fetch;
  saveSession(credentials: {access_token: string; refresh_token: string}): Promise<boolean>;
}
export async function exchangeSmsMfaProof(proof: string, deps: SmsExchangeDependencies): Promise<void> {
  const fail = () => new Error('MFA_EXCHANGE_FAILED');
  if (!/^[0-9a-f]{64}$/.test(proof) || !deps.publicApiKey) throw fail();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const access = await deps.getAccessToken();
    if (!access) throw fail();
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), 15000);
    const response = await deps.request('/auth/v1/spark/sms-mfa-exchange', {
      method: 'POST',
      headers: {'Content-Type':'application/json','Authorization':'Bearer '+access,'apikey':deps.publicApiKey},
      body: JSON.stringify({proof}),
      cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: controller.signal,
    });
    if (!response.ok) throw fail();
    const issued = await response.json() as {access_token?: unknown; refresh_token?: unknown};
    if (typeof issued.access_token !== 'string' || typeof issued.refresh_token !== 'string' ||
      !issued.access_token || !issued.refresh_token || issued.access_token===access) throw fail();
    if (!await deps.saveSession({access_token:issued.access_token,refresh_token:issued.refresh_token})) throw fail();
  } catch { throw fail(); }
  finally { if (timer !== undefined) clearTimeout(timer); }
}
