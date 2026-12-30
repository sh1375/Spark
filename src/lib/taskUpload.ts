import { supabase } from './supabase';
import { taskFileMetadata } from './taskAttachmentValidation';

export class TaskAttachmentError extends Error {}

const messages: Record<string,string> = {
  QUOTA: 'سهمیه فضای ذخیره‌سازی یا تعداد پیوست‌های شما تکمیل شده است.',
  SIZE: 'حجم فایل مجاز نیست.',
  TYPE: 'نوع فایل مجاز نیست.',
  FORMAT: 'محتوای فایل با فرمت اعلام‌شده سازگار نیست.',
  MALWARE: 'آنتی‌ویروس محتوای آلوده یا مشکوک شناسایی کرد.',
  SCANNER: 'سرویس بررسی امنیت فایل موقتاً در دسترس نیست.',
  UNAVAILABLE: 'سرویس بارگذاری فایل موقتاً در دسترس نیست.',
  BUSY: 'ظرفیت بررسی فایل تکمیل است؛ کمی بعد تلاش کنید.',
  ACCESS: 'شما اجازه بارگذاری پیوست در این اقدام را ندارید.',
};

export async function uploadTaskAttachment(taskId:string,file:File):Promise<{attachment_id:string;path:string}> {
  const validated=taskFileMetadata(file);
  if (!validated.ok) throw new TaskAttachmentError(validated.message);
  const {data:{session}}=await supabase.auth.getSession();
  if (!session) throw new TaskAttachmentError('برای بارگذاری پیوست باید وارد شوید.');
  const query=new URLSearchParams({task:taskId,size:String(file.size)});
  const res=await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/task-attachment-upload?${query}`,{
    method:'POST',
    headers:{
      Authorization:`Bearer ${session.access_token}`,
      apikey:import.meta.env.VITE_SUPABASE_ANON_KEY,
      'Content-Type':validated.mime,
      'X-Spark-File-Name':encodeURIComponent(file.name),
    },
    body:file,
  });
  const result=await res.json().catch(()=>({}));
  if (!res.ok) {
    const code=typeof result.error==='string'?result.error:'';
    throw new TaskAttachmentError(messages[code]??'بارگذاری پیوست ناموفق بود. لطفاً دوباره تلاش کنید.');
  }
  if (typeof result.attachment_id!=='string' || typeof result.path!=='string' ||
      !result.path.startsWith(session.user.id+'/'+taskId+'/')) {
    throw new TaskAttachmentError('پاسخ بارگذاری پیوست نامعتبر بود.');
  }
  return {attachment_id:result.attachment_id,path:result.path};
}
