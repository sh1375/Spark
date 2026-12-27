import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { baleBotApiUrl } from '../../supabase/functions/_shared/baleUrls.ts';

test('Bale API credentials stay in one path component on the fixed HTTPS origin', () => {
  for (const token of ['private-db-token', '123456789:synthetic_token_not_a_secret']) {
    for (const method of ['getMe','getWebhookInfo','setWebhook','deleteWebhook','getUpdates','sendMessage']) {
      const url = new URL(baleBotApiUrl(token, method));
      assert.equal(url.origin,'https://tapi.bale.ai');
      assert.equal(url.pathname, '/bot'+token+'/'+method);
      assert.equal(url.search,''); assert.equal(url.hash,'');
    }
  }
});
test('reject path and method injection or credentials with encoded separators', () => {
  for (const token of ['x/y','x/../y','x?y','x#y','x%2fy','x\\y','x\ny','https://evil.invalid','x@evil',null,'x'.repeat(257)])
    assert.equal(baleBotApiUrl(token,'sendMessage'),null);
  for(const method of ['sendMessage?x=1','../getMe','https://evil.invalid',null])
    assert.equal(baleBotApiUrl('private-token',method),null);
});
test('every Bale outbound caller uses the shared guard and blocks redirects', () => {
  const paths=['_shared/baleDelivery.ts','_shared/send-bale-auth-code.ts','bale-webhook/index.ts','send-daily-meetings/index.ts','messenger-proxy/index.ts'];
  for(const path of paths){
    const source=readFileSync(new URL('../../supabase/functions/'+path,import.meta.url),'utf8');
    assert.match(source,/baleBotApiUrl\(/);
    assert.match(source,/redirect:\s*["']error["']/);
    assert.doesNotMatch(source,/https:\/\/tapi\.bale\.ai\/bot\$\{/);
  }
});
test('Telegram link business operation uses the caller client and no service key', () => {
  const source=readFileSync(new URL('../../supabase/functions/telegram-link-generate/index.ts',import.meta.url),'utf8');
  assert.match(source,/authResult\.userClient\.rpc\("issue_my_telegram_link_v1"\)/);
  assert.doesNotMatch(source,/SUPABASE_SERVICE_ROLE_KEY|\.from\(/);
});
