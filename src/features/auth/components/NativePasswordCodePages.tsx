import { beginNativeAccountFlow } from '../services/nativeAccountFlow';
import { useState,useEffect,type FormEvent } from 'react';
import { authorizeNativePassword,getNativeAuthRequest,nativeCodeConfig,completeNativeCallback,nativeSmsRequest,nativeSmsVerify,type NativeRequest } from '../services/nativePasswordCode';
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
  const [mode,setMode]=useState<'identifier'|'sms'>('identifier');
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
          <button type="button" className={`spark-login-unified-tab${mode==='identifier'?' is-active':''}`} aria-pressed={mode==='identifier'} disabled={busy} onClick={()=>{setMode('identifier');setError('');}}><KeyRound/><span>ورود با شناسه</span></button>
          <button type="button" className={`spark-login-unified-tab${mode==='sms'?' is-active':''}`} aria-pressed={mode==='sms'} disabled={busy} onClick={()=>{setMode('sms');setPassword('');setError('');}}><Smartphone/><span>ورود با کد پیامکی</span></button>
        </nav>}
        {request?mode==='sms'?<NativeSmsForm request={request} onBusy={setBusy}/>:<form className="spark-reference-form" onSubmit={submit}>
          <label className="spark-reference-field"><span>نام کاربری، ایمیل یا شماره موبایل</span><div className="spark-reference-input-wrap"><UserRound className="spark-reference-input-icon"/><input type="text" name="username" value={identifier} onChange={e=>setIdentifier(e.target.value)} placeholder="شناسه ورود خود را وارد کنید" autoComplete="username" autoCapitalize="none" spellCheck={false} aria-describedby="spark-native-identifier-hint" dir="ltr" disabled={busy} maxLength={256} required /></div></label>
          <p id="spark-native-identifier-hint" className="spark-native-identifier-hint">{identifier.trim()? `نوع شناسه: ${labels[detected.method]}`:'نوع شناسه به‌صورت خودکار تشخیص داده می‌شود.'}</p>
          <label className="spark-reference-field"><span>رمز عبور</span><div className="spark-reference-input-wrap"><KeyRound className="spark-reference-input-icon"/><input type={show?'text':'password'} name="password" autoComplete="current-password" value={password} dir="ltr" onChange={e=>setPassword(e.target.value)} disabled={busy} required/><button type="button" className="spark-reference-eye" onClick={()=>setShow(v=>!v)} aria-label={show?'مخفی کردن رمز عبور':'نمایش رمز عبور'}>{show?<EyeOff/>:<Eye/>}</button></div></label>
          <label className="spark-reference-check"><input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)}/><span className="spark-reference-checkbox" aria-hidden="true"/><span>مرا به خاطر بسپار</span></label>
          {error&&<p role="alert">{error}</p>}
          <button type="submit" className="spark-reference-submit" disabled={busy} aria-busy={busy}>{busy?<><LoaderCircle className="spark-spin"/><span>در حال ورود...</span></>:<span>ورود</span>}</button>
        </form>:<p role="alert">درخواست ورود معتبر نیست. از سامانه دوباره شروع کنید.</p>}
        {c&&<div className="spark-native-footer-links">{request&&<button type="button" className="spark-reference-link spark-reference-center-link" disabled={busy} onClick={()=>{setBusy(true);void beginNativeAccountFlow('reset').catch(()=>{setBusy(false);setError('شروع بازیابی ممکن نیست. دوباره تلاش کنید.');});}}>رمز عبور خود را فراموش کرده‌ام؟</button>}<a href={c.appOrigin+'/'} className="spark-reference-back">بازگشت به سامانه</a></div>}
        </div></section>
    </main></div>;
}

function NativeSmsForm({request,onBusy}:{request:NativeRequest;onBusy:(busy:boolean)=>void}){
  const [phone,setPhone]=useState('');
  const [challenge,setChallenge]=useState('');
  const [otp,setOtp]=useState('');
  const [expiry,setExpiry]=useState(0);
  const [retry,setRetry]=useState(0);
  const [now,setNow]=useState(Date.now);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{const timer=window.setInterval(()=>setNow(Date.now()),1000);return()=>window.clearInterval(timer);},[]);
  const active=!!challenge&&expiry>now;
  const seconds=Math.max(0,Math.ceil((expiry-now)/1000));
  const resend=Math.max(0,Math.ceil((retry-now)/1000));
  const errorText=(status:number)=>status===429?'تعداد تلاش‌ها بیش از حد مجاز است. کمی بعد دوباره تلاش کنید.':status===401?'کد اشتباه یا منقضی شده است.':status===400?'شماره موبایل یا کد واردشده معتبر نیست.':'سرویس ورود پیامکی در حال حاضر در دسترس نیست.';
  const send=async()=>{
    if(busy||resend>0||inferNativeLoginIdentifier(phone).method!=='phone')return;
    setBusy(true);onBusy(true);setError('');
    try{
      const result=await nativeSmsRequest(request,inferNativeLoginIdentifier(phone).identifier);
      if(result.status!==200){setError(errorText(result.status));return;}
      const {challenge_id,expires_in_seconds,retry_after_seconds}=result.data;
      if(typeof challenge_id!=='string'||! /^[0-9a-f-]{36}$/i.test(challenge_id)||typeof expires_in_seconds!=='number'||typeof retry_after_seconds!=='number'||!Number.isInteger(expires_in_seconds)||!Number.isInteger(retry_after_seconds)||retry_after_seconds<1||expires_in_seconds>300||retry_after_seconds>expires_in_seconds)throw Error('invalid response');
      const t=Date.now();setNow(t);setChallenge(challenge_id);setOtp('');setExpiry(t+expires_in_seconds*1000);setRetry(t+retry_after_seconds*1000);
    }catch{setError('ارتباط با سرویس ارسال کد برقرار نشد.');}finally{setBusy(false);onBusy(false);}
  };
  const submit=async(e:FormEvent)=>{
    e.preventDefault();
    if(!active){await send();return;}
    if(busy||!/^\d{6}$/.test(otp))return;
    setBusy(true);onBusy(true);setError('');
    try{const result=await nativeSmsVerify(request,inferNativeLoginIdentifier(phone).identifier,challenge,otp);if(result.status!==200)setError(errorText(result.status));}
    catch{setError('ارتباط با سرویس ورود برقرار نشد.');}
    finally{setBusy(false);onBusy(false);}
  };
  return <form className="spark-reference-form" onSubmit={submit}>
    <label className="spark-reference-field"><span>شماره موبایل</span><div className="spark-reference-input-wrap"><Smartphone className="spark-reference-input-icon"/><input type="tel" name="phone" inputMode="tel" autoComplete="tel" dir="ltr" value={phone} placeholder="09123456789" maxLength={32} disabled={busy||active||resend>0} onChange={e=>{setPhone(e.target.value);setChallenge('');setError('');}} required/></div></label>
    {active&&<><label className="spark-reference-field"><span>کد تأیید پیامکی</span><div className="spark-reference-input-wrap"><KeyRound className="spark-reference-input-icon"/><input type="text" name="otp" autoComplete="one-time-code" inputMode="numeric" dir="ltr" maxLength={6} disabled={busy} value={otp} onChange={e=>setOtp(e.target.value.replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776)).replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632)).replace(/\D/g,'').slice(0,6))} required/></div></label><p className="spark-reference-timer">زمان باقی‌مانده: {seconds} ثانیه</p></>}
    {error&&<p role="alert">{error}</p>}
    <button type="submit" className="spark-reference-submit" disabled={busy||(active?otp.length!==6:resend>0||inferNativeLoginIdentifier(phone).method!=='phone')} aria-busy={busy}>{busy?<LoaderCircle className="spark-spin"/>:<span>{active?'تأیید و ورود':'ارسال کد'}</span>}</button>
    {active&&<button type="button" className="spark-reference-link spark-reference-center-link" disabled={busy||resend>0} onClick={()=>void send()}>{resend>0?`ارسال مجدد پس از ${resend} ثانیه`:'ارسال مجدد کد'}</button>}
  </form>;
}

export function NativePasswordCallbackPage(){
  const c=nativeCodeConfig();
  const [error,setError]=useState(false);
  useEffect(()=>{let mounted=true;void completeNativeCallback().catch(()=>{if(mounted)setError(true);});return()=>{mounted=false;};},[]);
  return <main className="spark-reference-login" dir="rtl">
    {error?<div role="alert"><p>ورود تکمیل نشد. دوباره از سامانه اقدام کنید.</p>{c&&<a href={c.appOrigin+'/'}>بازگشت</a>}</div>:<p role="status">در حال بررسی ورود امن...</p>}
  </main>;
}
