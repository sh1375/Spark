package api

import (
 "encoding/base64"
 "crypto/sha256"
 "net/http"
 "strings"
 "testing"
)
func TestSparkNativePasswordCodePrimitives(t *testing.T) {
 a,e:=sparkOpaqueCode();if e!=nil||!sparkCanonical32(a){t.Fatal("code generation",e)}
 b,e:=sparkOpaqueCode();if e!=nil||a==b||sparkCodeHash(a)==sparkCodeHash(b){t.Fatal("code collision",e)}
 v:=strings.Repeat("a",43); d:=sha256.Sum256([]byte(v)); c:=base64.RawURLEncoding.EncodeToString(d[:])
 if !sparkVerifyChallenge(c,v)||sparkVerifyChallenge(c,v+"a")||sparkVerifyChallenge(c,"short")||sparkVerifyChallenge(c+"=",v){t.Fatal("challenge mismatch")}
}
func TestSparkNativePasswordCodeConfiguration(t *testing.T) {
 t.Setenv("SPARK_NATIVE_PASSWORD_CODE_ENABLED","false")
 t.Setenv("SPARK_NATIVE_PASSWORD_CODE_CLIENT","spark-browser")
 t.Setenv("SPARK_NATIVE_PASSWORD_CODE_REDIRECT","https://spark.invalid/auth/callback")
 k:=base64.RawURLEncoding.EncodeToString(make([]byte,32))
 t.Setenv("SPARK_NATIVE_PASSWORD_CODE_KEY",k)
 r,_:=http.NewRequest("POST","https://internal.invalid",nil);r.Header.Set("X-Spark-Native-Code-Key",k)
 if _,e:=sparkAuthorizeInternal(r);e==nil{t.Fatal("disabled route accepted")}
 t.Setenv("SPARK_NATIVE_PASSWORD_CODE_ENABLED","true")
 if _,e:=sparkAuthorizeInternal(r);e!=nil{t.Fatal("valid fixture rejected",e)}
 r.Header.Add("X-Spark-Native-Code-Key",k)
 if _,e:=sparkAuthorizeInternal(r);e==nil{t.Fatal("duplicate key accepted")}
 r.Header.Del("X-Spark-Native-Code-Key")
 if _,e:=sparkAuthorizeInternal(r);e==nil{t.Fatal("missing key accepted")}
 t.Setenv("SPARK_NATIVE_PASSWORD_CODE_REDIRECT","https://user@spark.invalid/auth/callback")
 if _,ok:=sparkPasswordCodeConfiguration();ok{t.Fatal("credential URL accepted")}
}
