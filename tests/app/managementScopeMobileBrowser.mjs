import assert from "node:assert/strict";
import {chromium} from "playwright";
import {spawn} from "node:child_process";
const server=spawn(process.execPath,["node_modules/vite/bin/vite.js","--host","127.0.0.1","--port","4175","--strictPort"],{env:{...process.env,VITE_SUPABASE_ANON_KEY:"synthetic-test-key"},stdio:"inherit"});
let browser;
try{
  const url="http://127.0.0.1:4175/tests/app/managementScopeMobile.html";
  for(let i=0;i<60;i++){try{if((await fetch(url)).ok)break;}catch{}await new Promise(r=>setTimeout(r,500));}
  browser=await chromium.launch({channel:"chrome",headless:true,args:["--no-sandbox"]});
  for(const [width,height,dark] of [[320,740,false],[360,780,true],[393,852,false],[430,932,true],[1280,900,false]]){
    const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:1});
    const calls=[];
    await page.route("**/rest/v1/rpc/**",async route=>{
      const op=new URL(route.request().url()).pathname.split("/").pop();
      calls.push({op,body:route.request().postDataJSON()});
      const data=op==="get_management_capabilities_v1"?{decisions_view:true,decisions_manage:true,tasks_view:true,tasks_manage:true}:op==="get_management_scope_people_v1"?[{user_id:"test-1",full_name:"کاربر نمونه با عنوان طولانی",unit_name:"واحد نمونه"}]:op==="get_management_minutes_v1"?{rows:[],total_count:100}:op==="get_management_tasks_v2"?{rows:[],total_count:200}:{rows:[{id:"synthetic",title:"عنوان آزمایشی مصوبه با شرح طولانی برای آزمون",owner_name:"نمونه",unit_name:"واحد نمونه",status:"in_progress",progress_percent:45,overdue:true}],total_count:125};
      await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(data)});
    });
    await page.goto(url+(dark?"?dark=1":""));
    await page.locator('[data-mobile="scope-tabs"] > button').first().waitFor({state:"visible"});
    await page.evaluate(()=>document.fonts.ready);
    const metrics=await page.evaluate(()=>{
      const nodes=Array.from(document.querySelectorAll('[data-mobile="scope-tabs"] > button'));
      return {viewport:innerWidth,documentWidth:document.documentElement.scrollWidth,tabs:nodes.map(n=>{
        const label=n.querySelector('[data-mobile="scope-tab-label"]'),r=n.getBoundingClientRect(),l=label.getBoundingClientRect(),range=document.createRange();range.selectNodeContents(label);
        return {height:r.height,buttonWidth:r.width, labelWidth:l.width,textWidth:range.getBoundingClientRect().width, lineRects:range.getClientRects().length, whiteSpace:getComputedStyle(label).whiteSpace,inside:l.x>=r.x-1&&l.right<=r.right+1};
      }),status:document.querySelector('[data-mobile="scope-status"]').getBoundingClientRect().toJSON(),person:document.querySelector('[data-mobile="scope-person"]').getBoundingClientRect().toJSON(),refresh:document.querySelector('[data-mobile="scope-refresh"]').getBoundingClientRect().toJSON(),refreshLabel:getComputedStyle(document.querySelector('[data-mobile="scope-refresh-label"]')).display,listMax:getComputedStyle(document.querySelector('[data-mobile="scope-list"]')).maxHeight};
    });
    assert.equal(metrics.tabs.length,3);
    assert.ok(metrics.documentWidth<=width+1,JSON.stringify(metrics));
    if(width<640){
      for(const tab of metrics.tabs){assert.ok(tab.height>=44&&tab.inside&&tab.whiteSpace==="nowrap"&&tab.lineRects===1&&tab.textWidth<=tab.buttonWidth+1,JSON.stringify({width,tab}));}
      assert.ok(Math.abs(metrics.status.y-metrics.person.y)<=1,JSON.stringify(metrics));
      assert.ok(metrics.refresh.width>=44&&metrics.refresh.height>=44);
      assert.equal(metrics.refreshLabel,"none");assert.equal(metrics.listMax,"none");
    }else{
      assert.notEqual(metrics.refreshLabel,"none");assert.equal(metrics.listMax,"520px");
    }
    await page.locator('[data-mobile="scope-search"] input').fill("نمونه");
    await Promise.all([page.waitForResponse(response=>response.url().endsWith("/rpc/get_management_decisions_v3")&&response.request().postDataJSON()?.p_search==="نمونه"),page.locator('[data-mobile="scope-filter-actions"] button').first().click()]);
    await page.waitForFunction(()=>document.querySelector('[data-mobile="scope-search"] input')?.value==="نمونه");
    assert.ok(calls.some(c=>c.op==="get_management_decisions_v3"&&c.body?.p_search==="نمونه"));
    console.log("PASS management scope layout",width,dark?"dark":"light");
    await page.close();
  }
}finally{await browser?.close();server.kill();}
