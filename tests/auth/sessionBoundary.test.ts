import assert from 'node:assert/strict';
import test from 'node:test';
import {purgeStorage, clearNavigationState, browserSessionIdentity, finishLocalLogout, DEVICE_PUSH_OPT_OUT} from '../../src/lib/sessionBoundary.ts';
class FakeStorage implements Storage {
  map = new Map<string,string>();
  get length(){return this.map.size}
  clear(){this.map.clear()}
  getItem(key:string){return this.map.get(key)??null}
  setItem(key:string,value:string){this.map.set(key,value)}
  removeItem(key:string){this.map.delete(key)}
  key(index:number){return [...this.map.keys()][index]??null}
}
test('all session residues removed, unrelated and device preferences retained',()=>{
  const storage=new FakeStorage();
  const sensitive=['selectedMinuteId','spark_call_intent','user_status','spark_navigation_scope','urgent_dismissed_a','dismissed_mentions_conv_7','dismissed_mentions_ch_8','spark:task-view:a','spark-browser-notifications:a','meeting-manager-auth','meeting-manager-auth-user','meeting-manager-auth-code-verifier','spark_login_identifier','spark_login_method','spark-native-password-pkce-v1'];
  const preferences=['theme','accent_color','sidebar_collapsed','spark_calendar_density','chat_theme_settings','unrelated'];
  for(const key of [...sensitive,...preferences]) storage.setItem(key,key==='spark-browser-notifications:a'?'off':'fixture');
  purgeStorage(storage,true);
  for(const key of sensitive) assert.equal(storage.getItem(key),null,key);
  for(const key of preferences) assert.equal(storage.getItem(key),'fixture',key);
  assert.equal(storage.getItem(DEVICE_PUSH_OPT_OUT),'off');
});
test('account switch cleanup preserves the newly established auth token',()=>{
  const storage=new FakeStorage();
  storage.setItem('meeting-manager-auth','new-session');storage.setItem('selectedMinuteId','old-minute');
  purgeStorage(storage,false);
  assert.equal(storage.getItem('meeting-manager-auth'),'new-session');
  assert.equal(storage.getItem('selectedMinuteId'),null);
});
test('logout sanitizes private route and history while preserving unrelated history fields',()=>{
  const actual=clearNavigationState('https://spark.example/admin?minute=fixture&conference=xyz#private',{sparkNavigationV1:{user:'fixture'},other:1},true);
  assert.equal(actual.url,'https://spark.example/');
  assert.deepEqual(actual.state,{other:1});
});
test('native session identity distinguishes account/same-account session switches, not token rotations',()=>{
  const token=(session_id:string,other:string)=>'x.'+Buffer.from(JSON.stringify({session_id,other})).toString('base64url')+'.y';
  const identity=(id:string,sid:string,rot:string)=>browserSessionIdentity({user:{id},access_token:token(sid,rot)});
  assert.equal(identity('a','1','a'),identity('a','1','b'));
  assert.notEqual(identity('a','1','a'),identity('a','2','a'));
  assert.notEqual(identity('a','1','a'),identity('b','1','a'));
  assert.equal(browserSessionIdentity(null),null);
});
test('offline error, rejected promise and hanging revoke always clear local state and report unconfirmed',async()=>{
  for(const revoke of [async()=>({error:'offline'}),async()=>{throw Error('offline')},()=>new Promise<{error:unknown}>(()=>{})]){
    let cleaned=0;
    assert.equal(await finishLocalLogout(revoke,()=>cleaned++,10),false);
    assert.equal(cleaned,1);
  }
  let cleaned=0;
  assert.equal(await finishLocalLogout(async()=>({error:null}),()=>cleaned++,10),true);
  assert.equal(cleaned,1);
});
