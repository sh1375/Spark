import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { telegramBotApiUrl, telegramConnectUrl } from '../../supabase/functions/_shared/telegramUrls.ts';

const TOKEN = '123456789:synthetic_token_not_a_real_secret';
const EXPECTED = 'https://api.telegram.org/bot' + TOKEN + '/sendPhoto';
test('valid Telegram API token and fixed allowed method preserve documented URL', () => {
  assert.equal(telegramBotApiUrl(TOKEN,'sendPhoto'), EXPECTED);
  assert.equal(telegramBotApiUrl(' bot'+TOKEN+' ','sendPhoto'), EXPECTED);
  for (const method of ['getMe','getWebhookInfo','setWebhook','deleteWebhook','getUpdates','sendMessage']) {
    const url = new URL(telegramBotApiUrl(TOKEN,method));
    assert.equal(url.origin,'https://api.telegram.org');
    assert.equal(url.pathname, '/bot'+TOKEN+'/'+method);
    assert.equal(url.search,''); assert.equal(url.hash,'');
  }
});
test('reject unsafe token separators, controls, encoded separators and arbitrary methods', () => {
  for (const value of [
    TOKEN+'/../getMe', TOKEN+'?x=1', TOKEN+'#x', TOKEN+'%2fgetMe',
    TOKEN+'\\getMe', TOKEN+'\ngetMe', 'https://other.invalid/'+TOKEN,
    'bad:'+TOKEN, '123:short', null, 123, TOKEN+'@evil.invalid',
  ]) assert.equal(telegramBotApiUrl(value,'sendPhoto'),null);
  for (const method of ['../getMe','sendPhoto?x=1','https://other.invalid','sendPhoto#x','SendPhoto',null])
    assert.equal(telegramBotApiUrl(TOKEN,method),null);
});
test('Telegram connect URL uses one username path and one validated start parameter', () => {
  const valid='a'.repeat(32);
  assert.equal(telegramConnectUrl(' @synthetic_bot ',valid),'https://t.me/synthetic_bot?start='+valid);
  for(const name of ['x/y','https://evil.invalid','bot?x','bot#x','bot%2f']) assert.equal(telegramConnectUrl(name,valid),null);
  for(const token of ['a&other=1','a#x','a%2f','a/b','a\n','a'.repeat(65),null]) assert.equal(telegramConnectUrl('synthetic_bot',token),null);
});
test('all Telegram transport callers use shared guard and forbid credential-bearing redirects', () => {
 const source = p => readFileSync(new URL('../../supabase/functions/'+p+'/index.ts',import.meta.url),'utf8');
 for(const p of ['telegram-send-photo','telegram-webhook','messenger-proxy']) {
   const s = source(p);
   assert.match(s,/telegramBotApiUrl\(/);
   assert.match(s,/if \(!upstreamUrl\)/);
   assert.match(s,/redirect:\s*["']error["']/);
   assert.doesNotMatch(s,/https:\/\/api\.telegram\.org\/bot\$\{/);
 }
 assert.match(source('telegram-link-generate'),/telegramConnectUrl\(botUsername, token\)/);
 assert.doesNotMatch(source('telegram-send-photo'),/result\.description|e\?\.message/);
 assert.match(source('messenger-proxy'),/channel === 'telegram' && \(!upstream.ok/);
});
