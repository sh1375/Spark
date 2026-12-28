import test from "node:test";
import assert from "node:assert/strict";
import {invokeCoreSms} from "../../supabase/functions/_shared/smsProviders/providerRuntime.ts";
import {SMS_VENDOR_ORIGINS,type SmsVendorType} from "../../supabase/functions/_shared/smsProviders/providerHttp.ts";
const id="9223372036854775807",phone="09123456789",requestId="4f86668b-1e3e-446b-89fd-c83ec4683dd8";
const secret="synthetic-key-not-real";
const cases:[SmsVendorType,unknown,string?][]=[
 ["rest",{status:1,data:{packId:"11111111-2222-3333-4444-555555555555",messageIds:[id],cost:1}}],
 ["rahyab",`<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><doSendSMSResponse xmlns="http://tempuri.org/"><doSendSMSResult>Send OK.&lt;ReturnIDs&gt;${id}&lt;/ReturnIDs&gt;</doSendSMSResult></doSendSMSResponse></soap:Body></soap:Envelope>`,"text/xml"],
 ["rahyab_rest",id,"text/plain"],
 ["najva_v1",{return:{status:200},entries:[{messageid:id,status:1}]}],
 ["najva_v2",{return:{status:200},entries:[{messageid:id,status:1}]}],
 ["faraz_rest",{status:"success",data:{id,status:"sent"}}],
 ["meli_rest",{RetStatus:1,Value:id}],
 ["fara_rest",{RetStatus:1,Value:id}],
 ["kavenegar_rest",{return:{status:200},entries:[{messageid:id,status:4,cost:120}]}],
];
for(const [type,body,media] of cases){
 test("single send routes through "+type+" and returns validated receipt",async()=>{
   let calls=0;
   const result=await invokeCoreSms({provider_type:type,api_url:SMS_VENDOR_ORIGINS[type],api_key:secret,username:"synthetic-user",password:"synthetic-password",token:"synthetic-token",line_number:"10004346"},"send",{phone,message:"synthetic test",requestId},undefined,async(url,init)=>{
     calls++;assert.equal(new URL(String(url)).origin,SMS_VENDOR_ORIGINS[type]);assert.equal(init?.redirect,"error");
     return media?new Response(String(body),{headers:{"Content-Type":media}}):Response.json(body);
   });
   assert.equal(calls,1);assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.status,"accepted");assert.equal(result.messageId,id);assert.ok(!JSON.stringify(result).includes(secret));
 });
}
test("wrong saved origin rejects before connecting",async()=>{let calls=0;const r=await invokeCoreSms({provider_type:"faraz_rest",api_url:"https://evil.invalid",api_key:secret,line_number:"1000"},"send",{phone,message:"test",requestId},undefined,async()=>{calls++;return Response.json({});});assert.equal(calls,0);assert.equal(r.code,"SMS_PROVIDER_CONFIG_INVALID");});
test("Faraz request receipt is matched to a single actual delivery item",async()=>{const p={provider_type:"faraz_rest" as const,api_url:SMS_VENDOR_ORIGINS.faraz_rest,api_key:secret};
const mock=(request_id:string)=>async()=>Response.json({status:"success",data:{current_page:1,per_page:20,total:1,data:[{id:"123",request_id,status:"delivered",destination:phone}]}});
const good=await invokeCoreSms(p,"delivery",{messageId:id},undefined,mock(id));assert.equal(good.status,"delivered");
const bad=await invokeCoreSms(p,"delivery",{messageId:id},undefined,mock("99"));assert.equal(bad.ok,false);assert.equal(bad.status,"unknown");});
