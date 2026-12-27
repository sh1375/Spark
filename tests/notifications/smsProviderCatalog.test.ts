import assert from 'node:assert/strict';
import { test } from 'node:test';
import {groupSmsConnections,smsMethod} from '../../src/components/SmsConfig/providerCatalog.ts';
test('group both Rahyab methods under one vendor without merging connection identifiers',()=>{
const rows=[{id:'one',provider_type:'rahyab',is_active:true},{id:'two',provider_type:'rahyab_rest',is_active:true},{id:'three',provider_type:'rest',provider_name:'sms.ir',is_active:false}];
const grouped=groupSmsConnections(rows);
assert.equal(grouped.length,2);assert.equal(grouped[0].key,'rahyab');assert.deepEqual(grouped[0].connections.map(x=>x.id),['one','two']);assert.deepEqual(grouped[0].connections.map(smsMethod),['SOAP','REST API']);assert.equal(grouped[1].connections[0].is_active,false);
});
test('retain separate accounts of the same provider',()=>{const rows=[{id:'a',provider_type:'rahyab'},{id:'b',provider_type:'rahyab'}];assert.deepEqual(groupSmsConnections(rows)[0].connections.map(x=>x.id),['a','b']);});
