import { useState,useEffect,type FormEvent } from 'react';
import { authorizeNativePassword,getNativeAuthRequest,nativeCodeConfig,completeNativeCallback,type LoginMethod } from '../services/nativePasswordCode';
import { Eye,EyeOff,KeyRound,UserRound,LoaderCircle } from 'lucide-react';

export function NativePasswordOriginPage(){
  const [request]=useState(getNativeAuthRequest);
  const c=nativeCodeConfig();
  const [method,setMethod]=useState<LoginMethod>(request?.method??'username');
  const [identifier,setIdentifier]=useState(()=>{try{const savedMethod=localStorage.getItem('spark_login_method');return savedMethod===request?.method?localStorage.getItem('spark_login_identifier')??'':'';}catch{return '';}});
  const [remember,setRemember]=useState(true);
  const [password,setPassword]=useState('');
  const [show,setShow]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const labels={username:'نام کاربری',email:'ایمیل',phone:'شماره موبایل'};
  const submit=async(e:FormEvent)=>{
    e.preventDefault();if(!request||busy||!identifier.trim()||!password)return;
    setBusy(true);setError('');
    try{
      const status=await authorizeNativePassword(request,method,identifier.trim(),password);
      setPassword('');
      if(status===200){try{if(remember){localStorage.setItem('spark_login_method',method);localStorage.setItem('spark_login_identifier',identifier.trim());}else{localStorage.removeItem('spark_login_method');localStorage.removeItem('spark_login_identifier');}}catch{/* optional */}}
      if(status!==200)setError(status===429?'تعداد تلاش‌ها بیش از حد مجاز است. کمی بعد دوباره تلاش کنید.':status===403?'این روش ورود غیرفعال است.':status===503?'در حال حاضر امکان ورود وجود ندارد.':'شناسه ورود یا رمز عبور صحیح نیست.');
    }catch{setPassword('');setError('در حال حاضر امکان ورود وجود ندارد.');}
    finally{setBusy(false);}
  };
  return <div className="spark-reference-login" dir="rtl">
    <div className="spark-reference-matrix" aria-hidden="true"/><div className="spark-reference-grid" aria-hidden="true"/>
    <main className="spark-reference-shell">
      <section className="spark-reference-form-panel" aria-label="ورود به سامانه اسپارک">
        <div className="spark-reference-form-inner"><div className="spark-reference-brand">
          <div className="spark-reference-brand-mark"><img src="/logo-ui.webp" alt="Spark" width={58} height={58}/></div>
          <div className="spark-reference-wordmark" dir="ltr">Spark</div><h1>ورود به سیستم</h1><p>برای ادامه، وارد حساب کاربری خود شوید.</p>
        </div>
        {request?<form className="spark-reference-form" onSubmit={submit}>
          <div className="spark-login-unified-tabs" style={{gridTemplateColumns:"repeat(3,minmax(0,1fr))"}} role="tablist" aria-label="روش ورود">
            {(['username','email','phone'] as const).map(m=><button type="button" key={m} role="tab" aria-selected={m===method} className={`spark-login-unified-tab${m===method?' is-active':''}`} disabled={busy} onClick={()=>setMethod(m)}>{labels[m]}</button>)}
          </div>
          <label className="spark-reference-field"><span>{labels[method]}</span><div className="spark-reference-input-wrap"><UserRound className="spark-reference-input-icon"/><input type={method==='email'?'email':method==='phone'?'tel':'text'} name="username" value={identifier} onChange={e=>setIdentifier(e.target.value)} autoComplete="username" dir="ltr" disabled={busy} required /></div></label>
          <label className="spark-reference-field"><span>رمز عبور</span><div className="spark-reference-input-wrap"><KeyRound className="spark-reference-input-icon"/><input type={show?'text':'password'} name="password" autoComplete="current-password" value={password} dir="ltr" onChange={e=>setPassword(e.target.value)} disabled={busy} required/><button type="button" className="spark-reference-eye" onClick={()=>setShow(v=>!v)} aria-label={show?'مخفی کردن رمز عبور':'نمایش رمز عبور'}>{show?<EyeOff/>:<Eye/>}</button></div></label>
          <label className="spark-reference-check"><input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)}/><span>مرا به خاطر بسپار</span></label>
          {error&&<p role="alert">{error}</p>}
          <button type="submit" className="spark-reference-submit" disabled={busy}>{busy?<LoaderCircle className="spark-spin"/>:'ورود'}</button>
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
