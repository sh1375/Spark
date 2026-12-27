import { useState } from 'react';
import { Toaster } from 'react-hot-toast';
import { AuthPage } from '../../../components/AuthPage';
import { nativeCodeConfig } from '../services/nativePasswordCode';
export default function NativeAccountPage({mode}:{mode:'register'|'reset'}){
  const [complete,setComplete]=useState(false);
  const c=nativeCodeConfig();
  if(!c||location.origin!==c.authOrigin)return null;
  if(complete)return <main className="spark-reference-login spark-native-password-page" dir="rtl"><div className="spark-reference-shell"><section className="spark-reference-form-panel"><div className="spark-reference-form-inner"><h1>ثبت‌نام انجام شد</h1><p>اگر تأیید مدیر لازم باشد، پس از تأیید می‌توانید وارد شوید. برای ورود امن به سامانه برگردید.</p><a className="spark-reference-back" href={c.appOrigin+'/'}>بازگشت به سامانه و ورود</a></div></section></div></main>;
  return <><Toaster position="top-center" containerStyle={{zIndex:2147483647}} toastOptions={{duration:8000}}/><AuthPage dedicatedMode={mode} onSuccess={()=>setComplete(true)}/></>;
}
