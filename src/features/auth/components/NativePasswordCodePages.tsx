import { useState,useEffect,type FormEvent } from 'react';
import { authorizeNativePassword,getNativeAuthRequest,nativeCodeConfig,completeNativeCallback } from '../services/nativePasswordCode';
import { Eye,EyeOff,KeyRound,UserRound,LoaderCircle,ShieldCheck,CalendarDays,MessageCircle,UsersRound,Smartphone } from 'lucide-react';
import { inferNativeLoginIdentifier } from '../services/nativeLoginIdentifier';

export function NativeLoginAmbient(){
  return <div className="spark-native-ambient" aria-hidden="true">
      <div className="spark-native-orbit spark-native-orbit-left"><span/><span/><ShieldCheck className="spark-native-float"/></div>
      <div className="spark-native-orbit spark-native-orbit-right"><span/><span/><CalendarDays className="spark-native-float"/></div>
      <MessageCircle className="spark-native-float spark-native-message"/>
      <UsersRound className="spark-native-float spark-native-users"/>
    </div>;
}

export function NativePasswordOriginPage(){
  const [request]=useState(getNativeAuthRequest);
  const c=nativeCodeConfig();
  const [identifier,setIdentifier]=useState(()=>{try{return request?localStorage.getItem('spark_login_identifier')??'':'';}catch{return '';}});
  const [remember,setRemember]=useState(true);
  const [password,setPassword]=useState('');
  const [show,setShow]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const labels={username:'نام کاربری',email:'ایمیل',phone:'شماره موبایل'};
  const detected=inferNativeLoginIdentifier(identifier);
  const submit=async(e:FormEvent)=>{
    e.preventDefault();if(!request||busy||!identifier.trim()||!password)return;
    setBusy(true);setError('');
    try{
      const {method,identifier:canonical}=inferNativeLoginIdentifier(identifier);
      const status=await authorizeNativePassword(request,method,canonical,password);
      setPassword('');
      if(status===200){try{if(remember){localStorage.setItem('spark_login_method',method);localStorage.setItem('spark_login_identifier',identifier.trim());}else{localStorage.removeItem('spark_login_method');localStorage.removeItem('spark_login_identifier');}}catch{/* optional */}}
      if(status!==200)setError(status===429?'تعداد تلاش‌ها بیش از حد مجاز است. کمی بعد دوباره تلاش کنید.':status===403?'این روش ورود غیرفعال است.':status===503?'در حال حاضر امکان ورود وجود ندارد.':'شناسه ورود یا رمز عبور صحیح نیست.');
    }catch{setPassword('');setError('در حال حاضر امکان ورود وجود ندارد.');}
    finally{setBusy(false);}
  };
  return <div className="spark-reference-login spark-native-password-page" dir="rtl">
    <div className="spark-reference-matrix" aria-hidden="true"/>
    <div className="spark-reference-aurora spark-reference-aurora-a" aria-hidden="true"/>
    <div className="spark-reference-aurora spark-reference-aurora-b" aria-hidden="true"/>
    <NativeLoginAmbient/>
    <main className="spark-reference-shell">
      <section className="spark-reference-form-panel" aria-label="ورود به سامانه اسپارک">
        <div className="spark-reference-form-inner"><div className="spark-reference-brand">
          <div className="spark-reference-brand-mark"><img src="/logo-ui.webp" alt="Spark" width={58} height={58}/></div>
          <div className="spark-reference-wordmark" dir="ltr">Spark</div><h1>ورود به سیستم</h1><p>برای ادامه، وارد حساب کاربری خود شوید.</p>
        </div>
        {request&&c&&<nav className="spark-login-unified-tabs spark-native-methods" aria-label="روش ورود">
          <span className="spark-login-unified-tab is-active" aria-current="page"><KeyRound/>ورود</span>
          <a className="spark-login-unified-tab" href={c.appOrigin+'/?login=sms'}><Smartphone/>ورود با کد پیامکی</a>
        </nav>}
        {request?<form className="spark-reference-form" onSubmit={submit}>
          <label className="spark-reference-field"><span>نام کاربری، ایمیل یا شماره موبایل</span><div className="spark-reference-input-wrap"><UserRound className="spark-reference-input-icon"/><input type="text" name="username" value={identifier} onChange={e=>setIdentifier(e.target.value)} placeholder="شناسه ورود خود را وارد کنید" autoComplete="username" autoCapitalize="none" spellCheck={false} aria-describedby="spark-native-identifier-hint" dir="ltr" disabled={busy} maxLength={256} required /></div></label>
          <p id="spark-native-identifier-hint" className="spark-native-identifier-hint">{identifier.trim()? `نوع شناسه: ${labels[detected.method]}`:'نوع شناسه به‌صورت خودکار تشخیص داده می‌شود.'}</p>
          <label className="spark-reference-field"><span>رمز عبور</span><div className="spark-reference-input-wrap"><KeyRound className="spark-reference-input-icon"/><input type={show?'text':'password'} name="password" autoComplete="current-password" value={password} dir="ltr" onChange={e=>setPassword(e.target.value)} disabled={busy} required/><button type="button" className="spark-reference-eye" onClick={()=>setShow(v=>!v)} aria-label={show?'مخفی کردن رمز عبور':'نمایش رمز عبور'}>{show?<EyeOff/>:<Eye/>}</button></div></label>
          <label className="spark-reference-check"><input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)}/><span className="spark-reference-checkbox" aria-hidden="true"/><span>مرا به خاطر بسپار</span></label>
          {error&&<p role="alert">{error}</p>}
          <button type="submit" className="spark-reference-submit" disabled={busy} aria-busy={busy}>{busy?<><LoaderCircle className="spark-spin"/><span>در حال ورود...</span></>:<span>ورود</span>}</button>
        </form>:<p role="alert">درخواست ورود معتبر نیست. از سامانه دوباره شروع کنید.</p>}
        {c&&<a href={c.appOrigin+'/'} className="spark-reference-back">بازگشت به سامانه و سایر روش‌های ورود</a>}
        </div></section>
    </main></div>;
}
export function NativePasswordCallbackPage(){
  const c=nativeCodeConfig();
  const [error,setError]=useState(false);
  useEffect(()=>{let mounted=true;void completeNativeCallback().catch(()=>{if(mounted)setError(true);});return()=>{mounted=false;};},[]);
  return <main className="spark-reference-login" dir="rtl">
    {error?<div role="alert"><p>ورود تکمیل نشد. دوباره از سامانه اقدام کنید.</p>{c&&<a href={c.appOrigin+'/'}>بازگشت</a>}</div>:<p role="status">در حال بررسی ورود امن...</p>}
  </main>;
}
