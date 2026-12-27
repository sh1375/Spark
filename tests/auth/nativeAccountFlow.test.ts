import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read=(p:string)=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
test('native account grants have one-use redemption, expiry, server-side step gates and attempt budgets',()=>{
  const b=read('src/features/auth/services/nativeAccountFlow.ts');
  const a=read('src/features/auth/components/NativeAccountPage.tsx');
  const h=read('supabase/functions/_shared/nativeAccountFlow.ts');
  assert.match(a,/if\(!token\)return/);
  assert.match(b,/history.replaceState\(null,'',location.pathname\)/);
  assert.doesNotMatch(b,/localStorage|sessionStorage/);
  assert.match(h,/stage='start' and flow_hash is null and grant_expires_at>clock_timestamp/);
  assert.match(h,/requests<4/);assert.match(h,/verifies<10/);assert.match(h,/completes<3/);
  assert.match(h,/starts<60/);assert.match(h,/challenge_id=\$\{challenge\}::uuid/);
  for(const name of ['request-public-registration-otp','verify-public-registration-otp','request-phone-password-reset-otp','verify-phone-password-reset-otp','complete-phone-password-reset']){
    assert.match(read('supabase/functions/'+name+'/index.ts'),/Deno.serve\(withNativeAccountFlow/);
  }
  assert.match(read('supabase/functions/unified-recovery/index.ts'),/req.headers.get\("Authorization"\)!=="Bearer "\+key/);
});
