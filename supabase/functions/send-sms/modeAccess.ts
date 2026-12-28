// Explicit route allowlist prevents unknown modes from falling through to a raw send.
const modes=["send","test_connection","rahyab_test","rahyab_rest_test","rahyab_rest_delivery_lookup","clear_logs","dispatch","external","retry_meeting_sms","meeting_delivery_lookup","recurring_delivery","auth_otp"] as const;
type Mode=typeof modes[number];
const known=new Set<string>(modes);
const admin=new Set<string>(["send","test_connection","rahyab_test","rahyab_rest_test","rahyab_rest_delivery_lookup","clear_logs"]);
export function authorizeSmsMode(input:unknown,caller:{userId:string;isAdmin:boolean},scheduler:boolean):{ok:true;mode:Mode}|{ok:false;status:400|403;code:string}{
 const value=input===undefined?"send":input;
 if(typeof value!=="string"||!known.has(value))return {ok:false,status:400,code:"INVALID_SMS_MODE"};
 if(scheduler&&value!=="recurring_delivery")return{ok:false,status:403,code:"SCHEDULER_MODE_ONLY"};
 const service=caller.userId==="service";
 if((admin.has(value)&&!service&&!caller.isAdmin)||(value==="auth_otp"&&!service))return{ok:false,status:403,code:"SMS_MODE_DENIED"};
 return {ok:true,mode:value as Mode};
}
export function matchesSmsModeProvider(mode:string,provider:unknown):boolean {
 if(mode==="rahyab_test")return provider==="rahyab";
 if(mode==="rahyab_rest_test")return provider==="rahyab_rest";
 return true;
}
