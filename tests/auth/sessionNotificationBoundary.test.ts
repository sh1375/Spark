import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import {readFileSync} from 'node:fs';
const workerSource=readFileSync('public/pwa-notifications-sw.js','utf8');
test('notification worker drops unauthenticated/other-account pushes and clears active and dedup data on logout',async()=>{
 const maps=new Map<string,Map<string,Response>>();
 const listeners=new Map<string,(event:any)=>void>();
 const shown:any[]=[];let closed=0;
 const canonical=(key:string)=>new URL(key,'https://spark.example').href;
 const getCache=(name:string)=>{if(!maps.has(name))maps.set(name,new Map());return maps.get(name)!};
 const caches={
   async open(name:string){const map=getCache(name);return {async match(key:string){return map.get(canonical(key))?.clone()},async put(key:string,response:Response){map.set(canonical(key),response.clone())},async keys(){return [...map.keys()]},async delete(key:string){return map.delete(canonical(key))}}},
   async match(key:string,opts:{cacheName:string}){return maps.get(opts.cacheName)?.get(canonical(key))?.clone()},
   async delete(name:string){return maps.delete(name)}
 };
 const notifications:any[]=[];
 const self={location:{origin:'https://spark.example'},clients:{async matchAll(){return[]}},
   registration:{async showNotification(title:string,options:any){shown.push({title,options});notifications.push({close:()=>closed++})},async getNotifications(){return notifications}},
   addEventListener(name:string,handler:(event:any)=>void){listeners.set(name,handler)}};
 vm.runInNewContext(workerSource,{self,caches,URL,Response,Promise,crypto:webcrypto,TextEncoder});
 const dispatch=async(name:string,event:any)=>{let task:Promise<unknown>|undefined;listeners.get(name)!({source:{url:'https://spark.example/'},...event,waitUntil(p:Promise<unknown>){task=p}});await task};
 const push=(userId:string,id:string)=>dispatch('push',{data:{json:()=>({userId,notificationId:id,title:'fixture'})}});
 await push('old','first');assert.equal(shown.length,0);
 await dispatch('message',{source:{url:'https://untrusted.invalid/'},data:{type:'SPARK_SESSION_STARTED',userId:'old'}});
 await push('old','first');assert.equal(shown.length,0,'untrusted message started a session');
 await dispatch('message',{data:{type:'SPARK_SESSION_STARTED',userId:'old'}});
 await push('old','first');assert.equal(shown.length,1);
 await push('old','first');assert.equal(shown.length,1,'dedup changed');
 await push('other','second');assert.equal(shown.length,1);
 await dispatch('message',{data:{type:'SPARK_SESSION_ENDED'}});
 assert.ok(closed>=1);assert.equal(maps.has('spark-notification-session-v2'),false);assert.equal(maps.has('spark-notification-events-v2'),false);
 await push('old','third');assert.equal(shown.length,1,'logged-out push displayed');
 await dispatch('message',{data:{type:'SPARK_SESSION_STARTED',userId:'new'}});
 await push('old','fourth');assert.equal(shown.length,1,'old account push displayed');
 await push('new','fifth');assert.equal(shown.length,2,'new account push lost');
});
