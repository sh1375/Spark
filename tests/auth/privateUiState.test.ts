import test from 'node:test';
import assert from 'node:assert/strict';
import {getPrivateDismissals,putPrivateDismissals,clearPrivateUiState} from '../../src/lib/privateUiState.ts';
test('private dismissals are bounded, isolated, transient and erased at a session boundary',()=>{
  clearPrivateUiState();
  putPrivateDismissals('a',['id','id','']);
  assert.deepEqual(getPrivateDismissals('a'),['id']);
  assert.deepEqual(getPrivateDismissals('b'),[]);
  const list=getPrivateDismissals('a');list.push('untrusted');
  assert.deepEqual(getPrivateDismissals('a'),['id']);
  putPrivateDismissals('x',Array.from({length:600},(_,i)=>'id-'+i));
  assert.equal(getPrivateDismissals('x').length,512);
  clearPrivateUiState();assert.deepEqual(getPrivateDismissals('a'),[]);assert.deepEqual(getPrivateDismissals('x'),[]);
});
