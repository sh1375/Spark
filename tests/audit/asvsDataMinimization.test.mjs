import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = p => readFileSync(new URL('../../'+p, import.meta.url), 'utf8');
test('15.3.1 profile existence and SMS test screens request only the necessary fields', () => {
  assert.match(read('src/lib/supabase.ts'), /from\('profiles'\)\s*\.select\('id'\)\s*\.eq\('user_id', userId\)/);
  assert.match(read('src/components/SmsConfig/TestTab.tsx'), /from\('sms_providers'\)\.select\('id,title,provider_type,is_default,line_number'\)/);
  const own = read('src/components/ProfilePage.tsx').match(/from\('profiles'\)\.select\('([^']+)'\)/)?.[1];
  assert.ok(own && !/password|token|secret|webhook|\*/i.test(own));
});
test('15.3.1 audit read models and reports do not request unused row fields', () => {
  assert.match(read('src/components/UserManagement/LoginsPanel.tsx'), /select\('id,action,created_at,ip_address,user_agent'\)/);
  assert.match(read('src/components/UserManagement/UrlsPanel.tsx'), /select\('id,module,action,created_at'\)/);
  assert.match(read('src/components/ReportsPage.tsx'), /from\('tasks'\)\.select\('created_at,status'\)/);
  assert.match(read('src/components/ReportsPage.tsx'), /select\(REPORT_FIELDS\.filter/);
});
