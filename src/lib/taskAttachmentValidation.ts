import { accept, approved, canonical, metadata, MAX_ATTACHMENT } from "../../supabase/functions/_shared/chatPolicy";
export const TASK_ATTACHMENT_ACCEPT = accept;
export const TASK_ATTACHMENT_MAX = MAX_ATTACHMENT;
export function taskFileMetadata(file: Pick<File,"name"|"type"|"size">): {ok:true;mime:string}|{ok:false;message:string} {
  const mime=canonical(file.name,file.type);
  const failure=metadata(file.name,mime,file.size,approved);
  if (failure==="SIZE") return {ok:false,message:"فایل خالی است یا حجم آن بیشتر از ۵۰ مگابایت است."};
  if (failure || !mime) return {ok:false,message:"نوع فایل یا پسوند آن مجاز نیست."};
  return {ok:true,mime};
}
