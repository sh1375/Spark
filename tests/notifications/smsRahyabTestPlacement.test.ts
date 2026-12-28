import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../../src/components/SmsConfig/TestTab.tsx',import.meta.url),'utf8');
test('Rahyab SOAP and REST display only their established protocol-specific tests',()=>{
assert.ok(source.includes('selectedProviderObj&&!isRahyabProvider&&!isRahyabRestProvider&&<ProviderTools'));
assert.ok(source.includes('data-testid="rahyab-soap-tests"'));assert.ok(source.includes('data-testid="rahyab-rest-tests"'));
assert.ok(source.includes('RAHYAB_TESTS.map'));assert.ok(source.includes('RAHYAB_REST_TESTS.map'));
});