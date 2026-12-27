package api
import (
 "bytes"
 "context"
 "crypto"
 "crypto/rand"
 "crypto/rsa"
 "crypto/sha256"
 "encoding/base64"
 "encoding/json"
 "net/http/httptest"
 "net"
 "regexp"
 "time"
 "net/http"
 "strings"
 "testing"
 "golang.org/x/oauth2"
)
func TestSparkBankSSOBoundary(t *testing.T) {
 c:=bankSSOConfig{issuer:"https://identity.bank.example/oidc",client:"spark",origin:"https://spark.example",key:bytes.Repeat([]byte{7},32)}
 cipher,e:=bankSeal(c,"synthetic-only");if e!=nil||strings.Contains(cipher,"synthetic-only"){t.Fatal("secret not encrypted")}
 plain,e:=bankOpen(c,cipher);if e!=nil||plain!="synthetic-only"{t.Fatal("decrypt failed")}
 changed:=c;changed.client="other";if _,e=bankOpen(changed,cipher);e==nil{t.Fatal("wrong client decrypted credential")}
 for _,raw:=range []string{"http://identity.bank.example","https://u@identity.bank.example","https://identity.bank.example?x=1","https://identity.bank.example/#x"}{if _,e=bankSSOURL(raw);e==nil{t.Fatal("unsafe issuer accepted")}}
 r,_:=http.NewRequest("GET","https://wrong.example/token",nil);if _,e=(bankTransport{http.DefaultTransport,"https://identity.bank.example"}).RoundTrip(r);e==nil{t.Fatal("unexpected outbound host accepted")}
 if bankSubjectHash(c,"employee-1")==bankSubjectHash(changed,"employee-1"){t.Fatal("subject not scoped")}
 if bankSubjectHash(c,"employee-1")==bankSubjectHash(c,"employee-2"){t.Fatal("subject collision")}
 differentKey:=c;differentKey.key=bytes.Repeat([]byte{8},32)
 if bankPersonnelHash(c,"001234")==bankPersonnelHash(differentKey,"001234"){t.Fatal("personnel hash not keyed")}
 if bankSubjectHash(c,"001234")==bankPersonnelHash(c,"001234"){t.Fatal("mapping domains not separated")}
 if bankPersonnelHash(c,"001234")==bankPersonnelHash(c,"1234"){t.Fatal("leading zeros not preserved")}
 if bankPersonnelHash(c,"001234")==sparkCodeHash("spark-bank-personnel-v1\x00"+c.issuer+"\x00"+c.client+"\x00"+"001234"){t.Fatal("unkeyed personnel hash accepted")}
 if !regexp.MustCompile("^[0-9a-f]{64}$").MatchString(bankPersonnelHash(c,"001234")){t.Fatal("mapping digest format changed")}
}

func TestSparkBankSSOOIDC(t *testing.T) {
 key,e:=rsa.GenerateKey(rand.Reader,2048);if e!=nil{t.Fatal(e)}
 enc:=base64.RawURLEncoding
 var issuer string
 nonce:="nonce-synthetic-only"
 sign:=func(subject,aud,iss,tokenNonce string)string{
  header,_:=json.Marshal(map[string]string{"alg":"RS256","kid":"test-key","typ":"JWT"})
  payload,_:=json.Marshal(map[string]any{"iss":iss,"sub":subject,"employee_id":"001234","aud":aud,"nonce":tokenNonce,"iat":time.Now().Unix(),"exp":time.Now().Add(time.Minute).Unix()})
  raw:=enc.EncodeToString(header)+"."+enc.EncodeToString(payload)
  digest:=sha256.Sum256([]byte(raw));sig,err:=rsa.SignPKCS1v15(rand.Reader,key,crypto.SHA256,digest[:]);if err!=nil{t.Fatal(err)}
  return raw+"."+enc.EncodeToString(sig)
 }
 mux:=http.NewServeMux()
 mux.HandleFunc("/.well-known/openid-configuration",func(w http.ResponseWriter,r *http.Request){
  _=json.NewEncoder(w).Encode(map[string]any{"issuer":issuer,"authorization_endpoint":issuer+"/connect/authorize","token_endpoint":issuer+"/connect/token","jwks_uri":issuer+"/jwks","response_types_supported":[]string{"code"},"subject_types_supported":[]string{"public"},"id_token_signing_alg_values_supported":[]string{"RS256"},"code_challenge_methods_supported":[]string{"S256"}})
 })
 mux.HandleFunc("/jwks",func(w http.ResponseWriter,r *http.Request){_=json.NewEncoder(w).Encode(map[string]any{"keys":[]map[string]string{{"kty":"RSA","alg":"RS256","kid":"test-key","use":"sig","n":enc.EncodeToString(key.N.Bytes()),"e":"AQAB"}}})})
 mux.HandleFunc("/connect/token",func(w http.ResponseWriter,r *http.Request){
  id,secret,ok:=r.BasicAuth();if !ok||id!="spark"||secret!="synthetic-secret"||r.FormValue("code_verifier")!="synthetic-verifier"{http.Error(w,"invalid",400);return}
  w.Header().Set("Content-Type","application/json")
  _=json.NewEncoder(w).Encode(map[string]any{"access_token":"synthetic-provider-access","token_type":"Bearer","id_token":sign("synthetic-staff","spark",issuer,nonce)})
 })
 server:=httptest.NewTLSServer(mux);defer server.Close();issuer=server.URL
 old:=http.DefaultTransport;http.DefaultTransport=server.Client().Transport;defer func(){http.DefaultTransport=old}()
 c:=bankSSOConfig{issuer:issuer,client:"spark",origin:"https://spark.example",key:bytes.Repeat([]byte{7},32)}
 ctx,provider,client,e:=bankOIDC(context.Background(),c,"synthetic-secret");if e!=nil{t.Fatal(e)}
 if client.RedirectURL!="https://spark.example/auth/v1/spark/bank-sso/callback"{t.Fatal("unexpected callback")}
 tok,e:=client.Exchange(ctx,"synthetic-code",oauth2.VerifierOption("synthetic-verifier"));if e!=nil{t.Fatal(e)}
 raw,_:=tok.Extra("id_token").(string)
 identity,e:=bankVerifyIdentity(ctx,provider,c,raw,nonce,"subject","sub");if e!=nil||identity.subject!=bankSubjectHash(c,"synthetic-staff")||identity.lookup!=identity.subject{t.Fatal("known valid token rejected")}
 person,e:=bankVerifyIdentity(ctx,provider,c,raw,nonce,"personnel","employee_id");if e!=nil||person.lookup!=bankPersonnelHash(c,"001234")||person.subject!=identity.subject{t.Fatal("verified personnel identity failed")}
 for _,bad:=range []string{sign("synthetic-staff","other-client",issuer,nonce),sign("synthetic-staff","spark",issuer,"wrong"),sign("synthetic-staff","spark","https://wrong.example",nonce),""} {
  if _,e=bankVerifyIdentity(ctx,provider,c,bad,nonce,"subject","sub");e==nil{t.Fatal("invalid SSO token accepted")}
 }
}

func TestSparkBankPortalEndpoint(t *testing.T) {
 t.Setenv("SPARK_BANK_SSO_ISSUER","")
 c:=bankSSOConfig{origin:"https://spark.example",key:bytes.Repeat([]byte{7},32)}
 for _,bad:=range []string{"http://idp.bank.example","https://127.0.0.1","https://[::1]","https://localhost","https://metadata.google.internal","https://spark.example","https://shortname","https://u@idp.bank.example"} {
  if _,ok:=bankApplyEndpoint(c,bad,"spark");ok{t.Fatalf("unsafe portal issuer accepted: %s",bad)}
 }
 candidate,ok:=bankApplyEndpoint(c,"https://idp.bank.example:8443/identity","spark");if !ok||!candidate.restrictedDial{t.Fatal("valid corporate issuer rejected")}
 for _,bad:=range []string{"127.0.0.1","::1","169.254.169.254","fe80::1","0.0.0.0","224.0.0.1","100.100.100.200"}{if bankAllowedAddress(net.ParseIP(bad)){t.Fatalf("unsafe IP accepted: %s",bad)}}
 if !bankAllowedAddress(net.ParseIP("10.10.10.20")){t.Fatal("corporate private IP rejected")}
 t.Setenv("SPARK_BANK_SSO_ISSUER","https://idp.bank.example")
 if _,ok:=bankApplyEndpoint(c,"https://other.example","spark");ok{t.Fatal("operator issuer pin bypassed")}
}
