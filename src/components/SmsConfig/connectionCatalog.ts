export type SmsConnectionType = "rest"|"rahyab"|"rahyab_rest"|"najva_v1"|"najva_v2"|"faraz_rest"|"meli_rest"|"fara_rest"|"kavenegar_rest";
export const SMS_CONNECTIONS = [
  { type:"rest",vendor:"sms.ir", label:"SMS.ir", method:"REST API", origin:"https://api.sms.ir", username:false, legacy:true },
  { type:"rahyab",vendor:"rahyab",label:"رهیاب رایانه گستر",method:"SOAP",origin:"https://rahyabbulk.ir:8443/WebService/SMS.asmx",username:true,legacy:true },
  { type:"rahyab_rest",vendor:"rahyab",label:"رهیاب رایانه گستر",method:"REST API",origin:"https://rahyabbulk.ir:8443",username:true,legacy:true },
  { type:"najva_v1",vendor:"najva",label:"نجوا",method:"REST v1 تراکنشی",origin:"https://sms.najva.com",username:false,legacy:false },
  { type:"najva_v2",vendor:"najva",label:"نجوا",method:"REST v2 گروهی",origin:"https://sms.najva.com",username:false,legacy:false },
  { type:"faraz_rest",vendor:"faraz",label:"فراز اس‌ام‌اس",method:"REST API",origin:"https://api.iranpayamak.com",username:false,legacy:false },
  { type:"meli_rest",vendor:"meli",label:"ملی پیامک",method:"REST API",origin:"https://rest.payamak-panel.com",username:true,legacy:false },
  { type:"fara_rest",vendor:"fara",label:"فراپیامک",method:"REST API",origin:"https://rest.payamak-panel.com",username:true,legacy:false },
  { type:"kavenegar_rest",vendor:"kavenegar",label:"کاوه‌نگار",method:"REST API",origin:"https://api.kavenegar.com",username:false,legacy:false },
] as const;
export function getSmsConnection(type:unknown){return SMS_CONNECTIONS.find(c=>c.type===type);}
export function isNewSmsConnection(type:unknown){return getSmsConnection(type)?.legacy===false;}
// Unsupported SOAP operations are deliberately not options until the verified
// current HTTPS contract is available, rather than silently using HTTP.
export const SMS_VENDORS = [...new Map(SMS_CONNECTIONS.map(c=>[c.vendor,{key:c.vendor,label:c.label}])).values()];
