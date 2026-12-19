import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const read = (path) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');

test('user MFA settings use the canonical self-state reader without submitting an account identifier', () => {
  const selector = read('src/features/auth/components/MfaMethodSelector.tsx');
  const service = read('src/features/auth/services/mfaMethodPreferenceService.ts');
  assert.match(selector, /await loadCanonicalMfaState\(\)/);
  assert.match(service, /\.rpc\('get_my_canonical_mfa_state' as never\)/);
});

test('legacy custom MFA client retains challenge operations but does not access the internal state RPC', () => {
  const service = read('src/features/auth/services/customMfaService.ts');
  assert.doesNotMatch(service, /loadCustomMfaState|get_custom_mfa_state/);
  assert.match(service, /mode: 'create'/);
  assert.match(service, /mode: 'verify'/);
});
