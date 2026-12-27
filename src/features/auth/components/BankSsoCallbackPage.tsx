import { useEffect,useState } from 'react';
import { completeBankSso } from '../services/bankSso';
import SparkLoader from '../../../components/ui/SparkLoader';
export default function BankSsoCallbackPage(){
 const [error,setError]=useState(false);
 useEffect(()=>{let mounted=true;void completeBankSso().catch(()=>{if(mounted)setError(true);});return()=>{mounted=false;};},[]);
 return error?<main dir="rtl" className="min-h-screen flex flex-col items-center justify-center gap-4 p-6"><p role="alert">ورود سازمانی انجام نشد. از فعال بودن دسترسی خود مطمئن شوید و مجدداً تلاش کنید.</p><a href="/" className="text-blue-600">بازگشت به سامانه</a></main>:<SparkLoader message="در حال بررسی ورود سازمانی..."/>;
}
