import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { getVisiblePrimaryNavigationItems } from '../../src/app/layout/navigationMenu.ts';
import { finalizeGateway } from '../../supabase/functions/verify-phone-login-otp-v2/gatewayFinalization.ts';

const source = path => readFileSync(path, 'utf8');

test('only the dedicated dashboard decision controls the menu', () => {
  for (const isAdmin of [false,true]) for (const userPermissions of [null,undefined,{}, { management_dashboard: true }]) {
    for (const managementDashboardAllowed of [false,true]) {
      const items = getVisiblePrimaryNavigationItems({isAdmin,userPermissions,sparkVisible:true,managementDashboardAllowed});
      assert.equal(items.some(item => item.id === 'management-dashboard'),managementDashboardAllowed);
    }
  }
});

test('both dashboard responses require caller RPC before service requests', async () => {
  let serve;
  let calls = 0;
  let allowed = false;
  const src = source('supabase/functions/management-dashboard/index.ts').replace(/^import .*$/gm,'');
  const js = transformSync(src,{loader:'ts'}).code;
  const auth = async () => ({ok:true,userId:'a',userClient:{rpc:async key=>{
    assert.equal(key,'has_management_dashboard_access_v2');
    return {data:allowed};
  }}});
  new Function('Deno','requireFullAuthAccess','deniedResponse','createClient',js)(
    {env:{get:()=>''},serve:fn=>{serve=fn;}},auth,()=>new Response(null,{status:403}),
    ()=>({rpc:async()=>{calls++;return {data:{}};}}));
  for (const mode of ['summary','decisions']) {
    const response=await serve(new Request('https://example.invalid',{method:'POST',body:JSON.stringify({mode})}));
    assert.equal(response.status,403);
  }
  assert.equal(calls,0);
  allowed=true;
  await serve(new Request('https://example.invalid',{method:'POST',body:'{}'}));
  assert.equal(calls,1);
});

test('verification messages distinguish a rejected code from service and session failures',()=>{
  const src=source('src/components/AuthPage.tsx').split('function phoneVerificationError(')[1];
  const fn=new Function(transformSync('function phoneVerificationError('+src,{loader:'ts'}).code+';return phoneVerificationError')();
  const messages=[[401,'INVALID_OR_EXPIRED_OTP'],[401],[409],[429],[503],[503,'LOGIN_UNAVAILABLE','session'],[503,'LOGIN_UNAVAILABLE','gateway'],[200]];
  assert.equal(new Set(messages.map(args=>fn(...args))).size,messages.length);
});

test('gateway rejects unapproved session and cleans up exactly once',async()=>{
  let cleaned=0;
  const result=await finalizeGateway({
    authorizeGateway:async()=>({authorized:false}),cleanupCreatedSession:async()=>{cleaned++;}
  },{},'test');
  assert.equal(result.authorized,false);
  assert.equal(cleaned,1);
});

test('lost RPC reply requires successful reconciliation',async()=>{
  for (const authorized of [true,false]) {
    const outcome=await finalizeGateway({
      authorizeGateway:async()=>{throw new Error('timeout');},
      reconcileGateway:async()=>({authorized,errorCode:authorized?null:'NOT_COMMITTED'}),
      cleanupCreatedSession:async()=>true
    },{},'test');
    assert.equal(outcome.authorized,authorized);
  }
});

test('overlap layouts reserve a continuous lane in day, three, four, work-week and week grids',()=>{
  const shared=source('src/components/Calendar/CalendarViewShared.tsx');
  const code=shared.slice(shared.indexOf('const GUTTER ='),shared.indexOf('const onBlockDown ='));
  const style=new Function('colWidthMultiple','leftPct','widthPct',transformSync(code,{loader:'ts'}).code+';return insetStyle');
  for(const days of [1,3,4,5,7]) for(const columns of [1,2,3]) {
    const width=days===7?85:190;
    for(let i=0;i<columns;i++){
      const {left,right}=style(days,100*i/columns,100/columns);
      const px=s=>{const [percent,...terms]=s.match(/-?\d+(?:\.\d+)?/g).map(Number);return percent*width/100+(s.includes(' - ')?-terms[0]+terms[1]:terms[0]);};
      assert.ok(px(left)>=16);
      assert.ok(width-px(left)-px(right)>0);
    }
  }
});

test('related units require search and support adding and removing multiple units',()=>{
  const src=source('src/components/Minutes/Form/SectionDecisions.tsx').split('function RelatedUnits(')[1];
  const js=transformSync('function RelatedUnits('+src,{loader:'tsx',jsxFactory:'element'}).code;
  let query='',selected=[];
  const render=new Function('useState','element',js+';return RelatedUnits')(
    ()=>[query,value=>{query=value;}],(type,props,...children)=>({type,props,children}));
  const units=[{id:'a',name:'فناوری'},{id:'b',name:'فناوری شبکه'},{id:'c',name:'منابع'}];
  function buttons(){
    const tree=render({units,selected,disabled:false,onChange:v=>{selected=v;}});
    function visit(node){return node?.type==='button'?[node]:node?.children?.flat().flatMap(visit)??[];}
    return visit(tree);
  }
  assert.equal(buttons().length,0);
  query='فناوري';
  assert.equal(buttons().length,2);
  buttons()[0].props.onClick();
  query='فناوری';
  assert.equal(buttons().length,2);
  buttons()[1].props.onClick();
  assert.deepEqual(selected,['a','b']);
  buttons()[0].props.onClick();
  assert.deepEqual(selected,['b']);
});

test('direct SMS retry uses only the authenticated caller and the resolved job',async()=>{
  const text=source('supabase/functions/send-sms/handler.ts');
  const body=text.slice(text.indexOf('if (mode === "retry_meeting_sms")'),text.indexOf("if (mode === 'recurring_delivery')"));
  const invoke=new Function("return async function(mode,caller,body,supabase,json,deniedResponse,handleDispatchMode,handleExternalMode,sendRequest){"+body+"}")();
  let requests=0;
  let eligible=false;
  const server={rpc:async(key,args)=>{
    assert.equal(key,'resolve_failed_meeting_sms_v1');
    assert.equal(args.p_owner,'owner');
    return {data:eligible?{mode:'dispatch',targetUserId:'recipient',eventKey:'manual-1'}:null};
  }};
  const send=async({body})=>{
    requests++;
    assert.equal(body.targetUserId,'recipient');
    assert.equal(body.eventKey,'manual-1');
    assert.equal(body.mobiles,undefined);
    return Response.json({status:'sent'});
  };
  const retry=()=>invoke('retry_meeting_sms',{userId:'owner'},
    {meetingId:'meeting',logId:'1',targetUserId:'other',mobiles:['ignored']},server,
    data=>data,()=>null,send,send);
  assert.equal((await retry()).ok,false);
  assert.equal(requests,0);
  eligible=true;
  assert.equal((await retry()).ok,true);
  assert.equal(requests,1);
});
