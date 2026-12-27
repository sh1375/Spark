// Transient UI state tied to the active application session. Never write raw
// conversation, message or user identifiers into localStorage/sessionStorage.
const dismissed=new Map<string,string[]>();
const MAX_KEYS=128,MAX_IDS=512;
export function getPrivateDismissals(key:string):string[]{
  return [...(dismissed.get(key)??[])];
}
export function putPrivateDismissals(key:string,values:Iterable<string>):void{
  const ids=[...new Set(values)].filter(v=>typeof v==="string"&&v.length>0&&v.length<=128).slice(-MAX_IDS);
  dismissed.delete(key);
  dismissed.set(key,ids);
  if(dismissed.size>MAX_KEYS){const oldest=dismissed.keys().next().value;if(oldest!==undefined)dismissed.delete(oldest);}
}
export function clearPrivateUiState():void{dismissed.clear();}
