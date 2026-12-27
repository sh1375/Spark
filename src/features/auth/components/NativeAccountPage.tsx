import { useEffect,useState } from 'react';
import { Toaster } from 'react-hot-toast';
import { AuthPage } from '../../../components/AuthPage';
import { nativeCodeConfig } from '../services/nativePasswordCode';
import { redeemNativeAccountFlow } from '../services/nativeAccountFlow';
export default function NativeAccountPage({mode}:{mode:'register'|'reset'}){
  const [complete,setComplete]=useState(false);
  const [token,setToken]=useState<string|null>(null);
  const [invalid,setInvalid]=useState(false);
  useEffect(()=>{let mounted=true;void redeemNativeAccountFlow(mode).then(t=>{if(mounted)setToken(t);}).catch(()=>{if(mounted)setInvalid(true);});return()=>{mounted=false;};},[mode]);
  const c=nativeCodeConfig();
  if(!c||location.origin!==c.authOrigin)return null;
  if(!token)return <main className="spark-reference-login spark-native-password-page" dir="rtl"><div className="spark-reference-shell"><section className="spark-reference-form-panel"><div className="spark-reference-form-inner"><div className="spark-reference-brand"><div className="spark-reference-brand-mark"><img src="/logo-ui.webp" alt="Spark" width={58} height={58}/></div><div className="spark-reference-wordmark" dir="ltr">Spark</div><h1>{mode==='register'?'ثبت‌نام':'بازیابی رمز'}</h1></div>{invalid?<><p role="alert">درخواست معتبر نیست. از سامانه دوباره شروع کنید.</p><div className="spark-native-footer-links"><a className="spark-reference-back" href={c.appOrigin+'/'}>بازگشت به سامانه</a></div></>:<p role="status">در حال بررسی درخواست امن...</p>}</div></section></div></main>;
  if(complete)return <main className="spark-reference-login spark-native-password-page" dir="rtl"><div className="spark-reference-shell"><section className="spark-reference-form-panel"><div className="spark-reference-form-inner"><h1>ثبت‌نام انجام شد</h1><p>اگر تأیید مدیر لازم باشد، پس از تأیید می‌توانید وارد شوید. برای ورود امن به سامانه برگردید.</p><a className="spark-reference-back" href={c.appOrigin+'/'}>بازگشت به سامانه و ورود</a></div></section></div></main>;
  return <><Toaster position="top-center" containerStyle={{zIndex:2147483647}} toastOptions={{duration:8000}}/><AuthPage dedicatedMode={mode} accountFlowToken={token} onSuccess={()=>setComplete(true)}/></>;
}
