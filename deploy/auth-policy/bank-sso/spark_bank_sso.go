package api

// Bank SSO is an independent, opt-in OIDC relying party. It does not import
// external roles, link by email, create accounts, or enable legacy OAuth grants.
import (
 "context"
 "crypto/aes"
 "crypto/cipher"
 "crypto/hmac"
 "crypto/sha256"
 "crypto/rand"
 "crypto/subtle"
 "encoding/base64"
 "encoding/hex"
 "encoding/json"
 "errors"
 "net/http"
 "net"
 "io"
 "net/url"
 "os"
 "regexp"
 "strings"
 "time"

 "github.com/coreos/go-oidc/v3/oidc"
 "github.com/gofrs/uuid"
 "github.com/supabase/auth/internal/api/apierrors"
 "github.com/supabase/auth/internal/models"
 "github.com/supabase/auth/internal/storage"
 "golang.org/x/oauth2"
)

const bankSSOPath = "/auth/v1/spark/bank-sso"
const bankSSOCookie = "__Host-spark-bank-sso"
type bankSSOConfig struct { issuer, client, origin string; key []byte; restrictedDial bool }

func bankSSOURL(raw string) (*url.URL,error) {
 u,e:=url.Parse(raw)
 if e!=nil || u.Scheme!="https" || u.Host=="" || u.User!=nil || u.RawQuery!="" || u.Fragment!="" || u.Opaque!="" || strings.Contains(raw,"\\") { return nil,errors.New("invalid SSO URL") }
 return u,nil
}
// Bootstrap secrets remain server-only; the administrator supplies issuer/client in the panel.
func bankSSORootConfiguration() (bankSSOConfig,bool) {
 native,ok:=sparkPasswordCodeConfiguration()
 u,e:=bankSSOURL(native.redirect)
 key,kerr:=base64.RawURLEncoding.DecodeString(os.Getenv("SPARK_BANK_SSO_ENCRYPTION_KEY"))
 if !ok||e!=nil||kerr!=nil||len(key)!=32||!sparkCanonical32(os.Getenv("SPARK_BANK_SSO_ADMIN_KEY")) {return bankSSOConfig{},false}
 return bankSSOConfig{origin:u.Scheme+"://"+u.Host,key:key},true
}
var bankIssuerHostname=regexp.MustCompile("^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$")
func bankApplyEndpoint(c bankSSOConfig,raw,client string)(bankSSOConfig,bool){
 issuer,e:=bankSSOURL(raw)
 if e!=nil||len(raw)>2048||!sparkClientPattern.MatchString(client){return bankSSOConfig{},false}
 // A pre-existing explicitly provisioned issuer is a deliberate operator origin pin.
 legacy:=os.Getenv("SPARK_BANK_SSO_ISSUER")
 if legacy!=""&&raw!=legacy{return bankSSOConfig{},false}
 host:=strings.ToLower(issuer.Hostname())
 if app,err:=url.Parse(c.origin);err!=nil||strings.EqualFold(issuer.Hostname(),app.Hostname()){return bankSSOConfig{},false}
 if legacy=="" {
  // A new portal-managed issuer must be a DNS FQDN (private corporate DNS is allowed).
  if !bankIssuerHostname.MatchString(host)||net.ParseIP(host)!=nil||strings.HasSuffix(host,".localhost")||host=="metadata.google.internal"||strings.HasSuffix(host,".home.arpa")||strings.HasSuffix(host,".onion"){return bankSSOConfig{},false}
  c.restrictedDial=true
 }
 c.issuer=issuer.String();c.client=client
 return c,true
}
type bankEndpointRow struct{Issuer string `db:"issuer"`;Client string `db:"client_id"`}
func bankSSOConfiguration(db *storage.Connection) (bankSSOConfig,bool) {
 c,ok:=bankSSORootConfiguration();if !ok{return c,false}
 var row bankEndpointRow
 if e:=db.RawQuery("SELECT COALESCE((SELECT issuer FROM auth.spark_bank_sso_config WHERE singleton),'') AS issuer,COALESCE((SELECT client_id FROM auth.spark_bank_sso_config WHERE singleton),'') AS client_id").First(&row);e!=nil{return bankSSOConfig{},false}
 if row.Issuer==""&&row.Client=="" {row.Issuer=os.Getenv("SPARK_BANK_SSO_ISSUER");row.Client=os.Getenv("SPARK_BANK_SSO_CLIENT_ID")}
 return bankApplyEndpoint(c,row.Issuer,row.Client)
}
// Resolve each connection, reject local/metadata/invalid destinations, and dial
// the checked IP directly; TLS still authenticates the original issuer hostname.
func bankAllowedAddress(ip net.IP)bool{
 if ip==nil||!ip.IsGlobalUnicast()||ip.IsLoopback()||ip.IsLinkLocalUnicast()||ip.IsLinkLocalMulticast()||ip.IsUnspecified(){return false}
 if v:=ip.To4();v!=nil {return v[0]!=0&&v[0]!=127&&!(v[0]==100&&v[1]>=64&&v[1]<=127)&&!(v[0]==169&&v[1]==254)&&v[0]<224}
 return true
}
func bankSafeDial(ctx context.Context,network,address string)(net.Conn,error){
 host,port,e:=net.SplitHostPort(address);if e!=nil{return nil,e}
 ips,e:=net.DefaultResolver.LookupIPAddr(ctx,host);if e!=nil||len(ips)==0{return nil,errors.New("SSO DNS failed")}
 for _,ip:=range ips{if !bankAllowedAddress(ip.IP){return nil,errors.New("SSO address denied")}}
 dialer:=net.Dialer{Timeout:5*time.Second}
 for _,ip:=range ips{conn,e:=dialer.DialContext(ctx,network,net.JoinHostPort(ip.IP.String(),port));if e==nil{return conn,nil}}
 return nil,errors.New("SSO connection failed")
}
func (c bankSSOConfig) aad() []byte {return []byte("spark-bank-sso-v1\x00"+c.issuer+"\x00"+c.client)}
func bankSeal(c bankSSOConfig,plain string)(string,error){
 b,e:=aes.NewCipher(c.key);if e!=nil{return "",e};g,e:=cipher.NewGCM(b);if e!=nil{return "",e}
 n:=make([]byte,g.NonceSize());if _,e=rand.Read(n);e!=nil{return "",e}
 return base64.RawURLEncoding.EncodeToString(g.Seal(n,n,[]byte(plain),c.aad())),nil
}
func bankOpen(c bankSSOConfig,encoded string)(string,error){
 b,e:=aes.NewCipher(c.key);if e!=nil{return "",e};g,e:=cipher.NewGCM(b);if e!=nil{return "",e}
 v,e:=base64.RawURLEncoding.DecodeString(encoded);if e!=nil||len(v)<g.NonceSize()+g.Overhead(){return "",errors.New("invalid encrypted secret")}
 p,e:=g.Open(nil,v[:g.NonceSize()],v[g.NonceSize():],c.aad());return string(p),e
}
func bankSSOError() error {return apierrors.NewForbiddenError(apierrors.ErrorCodeInvalidCredentials,"bank SSO unavailable or unauthorized")}
func bankHeaders(w http.ResponseWriter){w.Header().Set("Cache-Control","no-store");w.Header().Set("Referrer-Policy","no-referrer");w.Header().Set("Pragma","no-cache")}
func bankCookie(w http.ResponseWriter,v string,max int){http.SetCookie(w,&http.Cookie{Name:bankSSOCookie,Value:v,Path:"/",Secure:true,HttpOnly:true,SameSite:http.SameSiteLaxMode,MaxAge:max})}
func bankCookieValue(r *http.Request)(string,bool){ c,e:=r.Cookie(bankSSOCookie);if e!=nil||!sparkCanonical32(c.Value){return "",false};return c.Value,true }
func bankRequestOrigin(c bankSSOConfig,r *http.Request) bool {return r.Header.Get("Origin")==c.origin}
func bankEqual(a,b string) bool {return subtle.ConstantTimeCompare([]byte(a),[]byte(b))==1}
// Personnel identifiers are low-entropy. Derive a dedicated HMAC key from the
// protected root key so a copied mapping table cannot be tested offline using
// public issuer/client configuration. Keep the key stable with the mappings.
func bankIdentityHash(c bankSSOConfig,kind,s string) string {
 derived:=hmac.New(sha256.New,c.key)
 _,_=derived.Write([]byte("spark-bank-identity-hmac-key-v1"))
 mac:=hmac.New(sha256.New,derived.Sum(nil))
 _,_=mac.Write([]byte("spark-bank-identity-v1\x00"+kind+"\x00"+c.issuer+"\x00"+c.client+"\x00"+s))
 return hex.EncodeToString(mac.Sum(nil))
}
func bankPersonnelHash(c bankSSOConfig,s string) string{return bankIdentityHash(c,"personnel",s)}
var bankClaimPattern=regexp.MustCompile("^[A-Za-z][A-Za-z0-9._:/-]{0,127}$")
var bankPersonnelPattern=regexp.MustCompile("^[0-9]{1,32}$")
func bankMode(mode,claim,scope string)bool{
 if mode!="subject"&&mode!="personnel"{return false};if mode=="subject"&&claim!="sub"{return false}
 if mode=="personnel"&&!bankClaimPattern.MatchString(claim){return false};switch strings.ToLower(claim){case "iss","aud","iat","exp","nbf","nonce","azp","name","given_name","family_name","email","email_verified","phone_number","preferred_username","role","roles","groups","sid","at_hash","c_hash":return false}
 if scope!=""&&(!bankClaimPattern.MatchString(scope)||strings.EqualFold(scope,"offline_access")||strings.EqualFold(scope,"openid")){return false};return true
}
func bankSubjectHash(c bankSSOConfig,s string) string {return bankIdentityHash(c,"subject",s)}
type bankRow struct {Secret string `db:"secret_cipher"`; Enabled bool `db:"enabled"`; Generation uuid.UUID `db:"generation"`; Mode string `db:"identity_mode"`; Claim string `db:"claim_name"`; Scope string `db:"identity_scope"`}
func bankRead(tx *storage.Connection,c bankSSOConfig,lock bool)(bankRow,error){
 var row bankRow
 q:="SELECT secret_cipher,enabled,generation,identity_mode,claim_name,identity_scope FROM auth.spark_bank_sso_config WHERE singleton AND issuer=? AND client_id=?"
 if lock {q+=" FOR SHARE"}
 e:=tx.RawQuery(q,c.issuer,c.client).First(&row);return row,e
}
type bankTransport struct {base http.RoundTripper;origin string}
func(t bankTransport) RoundTrip(r *http.Request)(*http.Response,error){
 u:=r.URL
 if u.Scheme!="https"||u.User!=nil||u.Fragment!=""||u.Scheme+"://"+u.Host!=t.origin{return nil,errors.New("SSO endpoint outside configured issuer origin")}
 resp,e:=t.base.RoundTrip(r);if e!=nil{return nil,e}; if resp.ContentLength>1048576 {resp.Body.Close();return nil,errors.New("SSO response exceeds limit")}; resp.Body=&bankLimitedBody{ReadCloser:resp.Body,remaining:1048576}; return resp,nil
}
type bankLimitedBody struct{io.ReadCloser;remaining int64}
func(b *bankLimitedBody)Read(p []byte)(int,error){if int64(len(p))>b.remaining+1{p=p[:b.remaining+1]};n,e:=b.ReadCloser.Read(p);b.remaining-=int64(n);if b.remaining<0{return 0,errors.New("SSO response exceeds limit")};return n,e}
func bankOIDC(ctx context.Context,c bankSSOConfig,secret string)(context.Context,*oidc.Provider,*oauth2.Config,error){
 issuer,e:=bankSSOURL(c.issuer);if e!=nil{return ctx,nil,nil,e}
 // Trusted, explicitly configured issuer may be on the bank private network.
 // No proxy environment, redirect, alternate origin, or TLS bypass.
 tr:=http.DefaultTransport.(*http.Transport).Clone();tr.Proxy=nil;tr.DisableKeepAlives=true
 if c.restrictedDial {tr.DialContext=bankSafeDial;tr.DialTLSContext=nil}
 hc:=&http.Client{Transport:bankTransport{tr,issuer.Scheme+"://"+issuer.Host},Timeout:10*time.Second,CheckRedirect:func(*http.Request,[]*http.Request)error{return errors.New("SSO redirect denied")}}
 ctx=oidc.ClientContext(ctx,hc)
 p,e:=oidc.NewProvider(ctx,c.issuer);if e!=nil{return ctx,nil,nil,e}
 ep:=p.Endpoint()
 for _,raw:=range []string{ep.AuthURL,ep.TokenURL}{
  u,e:=bankSSOURL(raw);if e!=nil||u.Scheme+"://"+u.Host!=issuer.Scheme+"://"+issuer.Host{return ctx,nil,nil,errors.New("invalid SSO endpoint")}
 }
 var doc struct { Methods []string `json:"code_challenge_methods_supported"`; JWKS string `json:"jwks_uri"`; Signing []string `json:"id_token_signing_alg_values_supported"`}
 if e=p.Claims(&doc);e!=nil{return ctx,nil,nil,e}
 supports:=func(v []string,w string)bool{for _,x:=range v{if x==w{return true}};return false}
 jwks,e:=bankSSOURL(doc.JWKS)
 // Skoruba/IdentityServer4 supports RS256 and S256. Never allow legacy plain PKCE.
 if e!=nil||jwks.Scheme+"://"+jwks.Host!=issuer.Scheme+"://"+issuer.Host||!supports(doc.Methods,"S256")||!supports(doc.Signing,"RS256"){return ctx,nil,nil,errors.New("required OIDC capabilities unavailable")}
 ep.AuthStyle=oauth2.AuthStyleInHeader
 return ctx,p,&oauth2.Config{ClientID:c.client,ClientSecret:secret,Endpoint:ep,RedirectURL:c.origin+bankSSOPath+"/callback",Scopes:[]string{oidc.ScopeOpenID}},nil
}
type bankFlow struct{
 StateHash string `db:"state_hash"`;CookieHash string `db:"cookie_hash"`;Challenge string `db:"challenge"`;Verifier string `db:"verifier"`;Nonce string `db:"nonce"`;Generation uuid.UUID `db:"generation"`;UserID *uuid.UUID `db:"user_id"`;SubjectHash *string `db:"subject_hash"`;LookupHash *string `db:"lookup_hash"`;Expires time.Time `db:"expires_at"`;Consumed *time.Time `db:"consumed_at"`;SessionID *uuid.UUID `db:"session_id"`
}
type bankAdmission struct {Allowed bool `db:"allowed"`}
func bankActiveProfile(tx *storage.Connection,userID uuid.UUID)bool{var p bankAdmission;e:=tx.RawQuery("SELECT auth.spark_bank_sso_active_profile(?) AS allowed",userID).First(&p);return e==nil&&p.Allowed}
func bankProfileReady(tx *storage.Connection)bool{var p bankAdmission;e:=tx.RawQuery("SELECT to_regprocedure('auth.spark_bank_sso_active_profile(uuid)') IS NOT NULL AND to_regprocedure('auth.spark_bank_sso_local_mfa_ready(uuid)') IS NOT NULL AND EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='private' AND p.proname='spark_bank_sso_base_access_v1' AND p.pronargs=0) AND EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='private' AND p.proname='evaluate_current_auth_access' AND p.pronargs=0 AND strpos(p.prosrc,'spark_bank_sso_sessions')>0) AS allowed").First(&p);return e==nil&&p.Allowed}
func bankLocalMFAReady(tx *storage.Connection,userID uuid.UUID)bool{var p bankAdmission;e:=tx.RawQuery("SELECT auth.spark_bank_sso_local_mfa_ready(?) AS allowed",userID).First(&p);return e==nil&&p.Allowed}
type bankLink struct {UserID uuid.UUID `db:"user_id"`; Bound *string `db:"bound_subject_hash"`}
func bankMappedUser(tx *storage.Connection,c bankSSOConfig,mode,lookup,subject string,bind bool)(*models.User,error){
 var link bankLink
 if e:=tx.RawQuery("SELECT user_id,bound_subject_hash FROM auth.spark_bank_sso_links WHERE issuer=? AND client_id=? AND identity_mode=? AND subject_hash=? FOR UPDATE",c.issuer,c.client,mode,lookup).First(&link);e!=nil{return nil,bankSSOError()}
 user,e:=models.FindUserByID(tx,link.UserID);if e!=nil||user.IsBanned()||user.DeletedAt!=nil||!bankActiveProfile(tx,user.ID)||!bankLocalMFAReady(tx,user.ID){return nil,bankSSOError()}
 if mode=="subject" {if !bankEqual(lookup,subject){return nil,bankSSOError()}} else if mode=="personnel" {
  if link.Bound==nil {if !bind{return nil,bankSSOError()};if e=tx.RawQuery("UPDATE auth.spark_bank_sso_links SET bound_subject_hash=? WHERE issuer=? AND client_id=? AND identity_mode=? AND subject_hash=? AND bound_subject_hash IS NULL",subject,c.issuer,c.client,mode,lookup).Exec();e!=nil{return nil,bankSSOError()}} else if !bankEqual(*link.Bound,subject){return nil,bankSSOError()}
 } else {return nil,bankSSOError()}
 return user,nil
}
func (a *API) sparkBankSSOStatus(w http.ResponseWriter,r *http.Request) error{
 bankHeaders(w);c,ok:=bankSSOConfiguration(a.db.WithContext(r.Context()));enabled:=false
 if ok&&bankProfileReady(a.db.WithContext(r.Context())) {row,e:=bankRead(a.db.WithContext(r.Context()),c,false);if e==nil&&row.Enabled{_,e=bankOpen(c,row.Secret);enabled=e==nil}}
 return sendJSON(w,http.StatusOK,map[string]bool{"enabled":enabled})
}
func (a *API) sparkBankSSOStart(w http.ResponseWriter,r *http.Request) error{
 bankHeaders(w);c,ok:=bankSSOConfiguration(a.db.WithContext(r.Context()));if !ok||!bankRequestOrigin(c,r){return bankSSOError()}
 if e:=a.performRateLimiting(a.limiterOpts.Token,r);e!=nil{return e}
 r.Body=http.MaxBytesReader(w,r.Body,1024);var body struct {Challenge string `json:"challenge"`}
 d:=json.NewDecoder(r.Body);d.DisallowUnknownFields();if d.Decode(&body)!=nil||!sparkCanonical32(body.Challenge){return bankSSOError()}
 db:=a.db.WithContext(r.Context());if !bankProfileReady(db){return bankSSOError()};row,e:=bankRead(db,c,false);if e!=nil||!row.Enabled{return bankSSOError()}
 secret,e:=bankOpen(c,row.Secret);if e!=nil{return bankSSOError()}
 _,_,oc,e:=bankOIDC(r.Context(),c,secret);if e!=nil||!bankMode(row.Mode,row.Claim,row.Scope){return bankSSOError()};// The standard subject claim is already supplied by openid. Only request a\n // bank-configured extra scope when personnel-code mapping actually needs it.\n if row.Mode=="personnel"&&row.Scope!=""{oc.Scopes=append(oc.Scopes,row.Scope)}
 state,e:=sparkOpaqueCode();if e!=nil{return bankSSOError()};cookie,e:=sparkOpaqueCode();if e!=nil{return bankSSOError()}
 nonce,e:=sparkOpaqueCode();if e!=nil{return bankSSOError()};verifier,e:=sparkOpaqueCode();if e!=nil{return bankSSOError()}
 encrypted,e:=bankSeal(c,verifier);if e!=nil{return bankSSOError()}
 e=db.Transaction(func(tx *storage.Connection)error{
  current,e:=bankRead(tx,c,true);if e!=nil||!current.Enabled||current.Generation!=row.Generation{return bankSSOError()}
  if e=tx.RawQuery("DELETE FROM auth.spark_bank_sso_flows WHERE state_hash IN (SELECT state_hash FROM auth.spark_bank_sso_flows WHERE expires_at<clock_timestamp()-interval '10 minutes' LIMIT 256 FOR UPDATE SKIP LOCKED)").Exec();e!=nil{return e}
  return tx.RawQuery("INSERT INTO auth.spark_bank_sso_flows(state_hash,cookie_hash,challenge,verifier,nonce,generation,expires_at) VALUES (?,?,?,?,?,?,clock_timestamp()+interval '5 minutes')",sparkCodeHash(state),sparkCodeHash(cookie),body.Challenge,encrypted,nonce,row.Generation).Exec()
 });if e!=nil{return bankSSOError()}
 bankCookie(w,cookie,600)
 return sendJSON(w,http.StatusOK,map[string]string{"url":oc.AuthCodeURL(state,oauth2.S256ChallengeOption(verifier),oidc.Nonce(nonce))})
}
type bankIdentity struct{subject,lookup string}
func bankVerifyIdentity(ctx context.Context,p *oidc.Provider,c bankSSOConfig,raw,nonce,mode,claim string)(bankIdentity,error){
 if raw==""||len(raw)>32768||!bankMode(mode,claim,""){return bankIdentity{},bankSSOError()}
 token,e:=p.Verifier(&oidc.Config{ClientID:c.client,SupportedSigningAlgs:[]string{"RS256"}}).Verify(ctx,raw)
 if e!=nil{return bankIdentity{},bankSSOError()}
 var claims struct{Azp string `json:"azp"`}
 if token.Claims(&claims)!=nil||!bankEqual(token.Nonce,nonce)||token.Subject==""||len(token.Subject)>255||strings.ContainsAny(token.Subject,"\x00\r\n")||len(token.Audience)!=1||token.Audience[0]!=c.client||(claims.Azp!=""&&claims.Azp!=c.client)||token.IssuedAt.Before(time.Now().Add(-10*time.Minute))||token.IssuedAt.After(time.Now().Add(time.Minute)){return bankIdentity{},bankSSOError()}
 subject:=bankSubjectHash(c,token.Subject)
 if mode=="subject"{return bankIdentity{subject,subject},nil}
 var all map[string]json.RawMessage;if token.Claims(&all)!=nil{return bankIdentity{},bankSSOError()}
 var personnel string;if json.Unmarshal(all[claim],&personnel)!=nil||!bankPersonnelPattern.MatchString(personnel){return bankIdentity{},bankSSOError()}
 return bankIdentity{subject,bankPersonnelHash(c,personnel)},nil
}
func (a *API) sparkBankSSOCallback(w http.ResponseWriter,r *http.Request) error{
 bankHeaders(w);c,ok:=bankSSOConfiguration(a.db.WithContext(r.Context()));if !ok{return bankSSOError()}
 if e:=a.performRateLimiting(a.limiterOpts.Token,r);e!=nil{return e}
 q:=r.URL.Query();state:=q.Get("state");code:=q.Get("code");cookie,ok:=bankCookieValue(r)
 if !ok||!sparkCanonical32(state)||len(code)==0||len(code)>4096||len(q["state"])!=1||len(q["code"])!=1||q.Get("error")!=""{return bankSSOError()}
 db:=a.db.WithContext(r.Context());var f bankFlow;var row bankRow
 e:=db.Transaction(func(tx *storage.Connection)error{
  var e error;row,e=bankRead(tx,c,true);if e!=nil||!row.Enabled{return bankSSOError()}
  if e=tx.RawQuery("SELECT state_hash,cookie_hash,challenge,verifier,nonce,generation,expires_at FROM auth.spark_bank_sso_flows WHERE state_hash=? AND cookie_hash=? AND generation=? AND NOT callback_claimed AND expires_at>clock_timestamp() FOR UPDATE",sparkCodeHash(state),sparkCodeHash(cookie),row.Generation).First(&f);e!=nil{return e}
  return tx.RawQuery("UPDATE auth.spark_bank_sso_flows SET callback_claimed=true WHERE state_hash=?",f.StateHash).Exec()
 });if e!=nil{return bankSSOError()}
 secret,e:=bankOpen(c,row.Secret);if e!=nil{return bankSSOError()};verifier,e:=bankOpen(c,f.Verifier);if e!=nil{return bankSSOError()}
 ctx,p,oc,e:=bankOIDC(r.Context(),c,secret);if e!=nil{return bankSSOError()}
 tok,e:=oc.Exchange(ctx,code,oauth2.VerifierOption(verifier));if e!=nil{return bankSSOError()}
 raw,_:=tok.Extra("id_token").(string);identity,e:=bankVerifyIdentity(ctx,p,c,raw,f.Nonce,row.Mode,row.Claim);if e!=nil{return bankSSOError()}
 handoff,e:=sparkOpaqueCode();if e!=nil{return bankSSOError()}
 e=db.Transaction(func(tx *storage.Connection)error{
  current,e:=bankRead(tx,c,true);if e!=nil||!current.Enabled||current.Generation!=row.Generation{return bankSSOError()}
  user,e:=bankMappedUser(tx,c,row.Mode,identity.lookup,identity.subject,true);if e!=nil{return e}
  return tx.RawQuery("UPDATE auth.spark_bank_sso_flows SET code_hash=?,user_id=?,subject_hash=?,lookup_hash=?,verifier='',nonce='',expires_at=clock_timestamp()+interval '120 seconds' WHERE state_hash=? AND generation=? AND callback_claimed AND code_hash IS NULL",sparkCodeHash(handoff),user.ID,identity.subject,identity.lookup,f.StateHash,row.Generation).Exec()
 });if e!=nil{return bankSSOError()}
 // Only our one-time, browser-bound code (never an IdP or app token) leaves the server.
 http.Redirect(w,r,c.origin+"/auth/sso-callback#code="+handoff,http.StatusSeeOther);return nil
}
func (a *API) sparkBankSSOExchange(w http.ResponseWriter,r *http.Request)error{
 bankHeaders(w);c,ok:=bankSSOConfiguration(a.db.WithContext(r.Context()));if !ok||!bankRequestOrigin(c,r){return bankSSOError()}
 if e:=a.performRateLimiting(a.limiterOpts.Token,r);e!=nil{return e}
 r.Body=http.MaxBytesReader(w,r.Body,1024);var body struct{Code string `json:"code"`;Verifier string `json:"verifier"`}
 d:=json.NewDecoder(r.Body);d.DisallowUnknownFields();cookie,ok:=bankCookieValue(r)
 if !ok||d.Decode(&body)!=nil||!sparkCanonical32(body.Code)||!sparkCanonical32(body.Verifier){return bankSSOError()}
 db:=a.db.WithContext(r.Context());var token *AccessTokenResponse;var gp models.GrantParams;gp.FillGrantParams(r);headers:=make(http.Header)
 e:=db.Transaction(func(tx *storage.Connection)error{
  row,e:=bankRead(tx,c,true);if e!=nil||!row.Enabled{return bankSSOError()}
  var f bankFlow
  if e=tx.RawQuery("SELECT state_hash,cookie_hash,challenge,generation,user_id,subject_hash,lookup_hash,expires_at,consumed_at,session_id FROM auth.spark_bank_sso_flows WHERE code_hash=? FOR UPDATE",sparkCodeHash(body.Code)).First(&f);e!=nil{return bankSSOError()}
  if f.Generation!=row.Generation||!bankEqual(f.CookieHash,sparkCodeHash(cookie))||!sparkVerifyChallenge(f.Challenge,body.Verifier)||f.UserID==nil||f.SubjectHash==nil||f.LookupHash==nil{return bankSSOError()}
  if f.Consumed!=nil {if f.SessionID!=nil{if e=models.LogoutSession(tx,*f.SessionID);e!=nil{return e}};return storage.NewCommitWithError(bankSSOError())}
  if !time.Now().Before(f.Expires){return bankSSOError()}
  user,e:=bankMappedUser(tx,c,row.Mode,*f.LookupHash,*f.SubjectHash,false);if e!=nil||user.ID!=*f.UserID{return bankSSOError()}
  if e=models.NewAuditLogEntry(a.config.AuditLog,r,tx,user,models.LoginAction,"",map[string]interface{}{"provider":"spark_bank_oidc","flow":"authorization_code"});e!=nil{return e}
  token,e=a.tokenService.IssueRefreshToken(r,headers,tx,user,models.OAuth,gp);if e!=nil{return e}
  sid,e:=uuid.FromString(headers.Get("sb-auth-session-id"));if e!=nil||sid==uuid.Nil{return bankSSOError()}
  // Mark the session in the very same transaction as native token issuance.
  // The canonical application gate never admits marked AAL1 sessions as FULL.
  if e=tx.RawQuery("INSERT INTO auth.spark_bank_sso_sessions(session_id,user_id) VALUES(?,?)",sid,user.ID).Exec();e!=nil{return e}
  return tx.RawQuery("UPDATE auth.spark_bank_sso_flows SET consumed_at=clock_timestamp(),session_id=? WHERE state_hash=?",sid,f.StateHash).Exec()
 });if e!=nil||token==nil{return bankSSOError()}
 bankCookie(w,"",-1);return sendJSON(w,http.StatusOK,token)
}
// Internal-only management route. The trusted Edge gateway must verify FULL/AAL2
// and security-admin permission; no external credential is returned.
func (a *API) sparkBankSSOAdmin(w http.ResponseWriter,r *http.Request)error{
 bankHeaders(w);adminKey:=os.Getenv("SPARK_BANK_SSO_ADMIN_KEY");keys:=r.Header.Values("X-Spark-Bank-SSO-Admin-Key");if !sparkCanonical32(adminKey)||len(keys)!=1||!bankEqual(keys[0],adminKey){return bankSSOError()}
 root,ok:=bankSSORootConfiguration();if !ok{return sendJSON(w,http.StatusOK,map[string]any{"ready":false,"enabled":false})}
 r.Body=http.MaxBytesReader(w,r.Body,8192);var body struct{Action string `json:"action"`;Issuer string `json:"issuer"`;Client string `json:"client_id"`;Secret string `json:"secret"`;Subject string `json:"subject"`;UserID string `json:"user_id"`;Actor string `json:"actor"`;Mode string `json:"identity_mode"`;Claim string `json:"claim_name"`;Scope string `json:"identity_scope"`;Approved bool `json:"claim_authoritative"`}
 d:=json.NewDecoder(r.Body);d.DisallowUnknownFields();if d.Decode(&body)!=nil{return bankSSOError()}
 db:=a.db.WithContext(r.Context())
 if !bankProfileReady(db){return sendJSON(w,http.StatusOK,map[string]any{"ready":false,"enabled":false})}
 c,configured:=bankSSOConfiguration(db)
 if body.Action=="status"{
  var row bankRow;var rowOK bool
  if configured {var e error;row,e=bankRead(db,c,false);rowOK=e==nil}
  return sendJSON(w,http.StatusOK,map[string]any{"ready":true,"enabled":rowOK&&row.Enabled,"configured":rowOK&&row.Secret!="","issuer":c.issuer,"client_id":c.client,"callback":root.origin+bankSSOPath+"/callback","identity_mode":row.Mode,"claim_name":row.Claim,"identity_scope":row.Scope})
 }
 actorID,e:=uuid.FromString(body.Actor);if e!=nil||actorID==uuid.Nil{return bankSSOError()}
 actor,e:=models.FindUserByID(db,actorID);if e!=nil||actor.IsBanned()||actor.DeletedAt!=nil{return bankSSOError()}
 var sealed string
 requested:=c
 if body.Action=="enable"||body.Action=="save"||body.Action=="test"{
  // Older clients may omit the pair only when an operator-configured or stored pair already exists.
  if body.Issuer!=""||body.Client!=""{var valid bool;requested,valid=bankApplyEndpoint(root,body.Issuer,body.Client);if !valid{return bankSSOError()}}else if !configured{return bankSSOError()}
 }
 if body.Action=="test"{
  if _,_,_,e=bankOIDC(r.Context(),requested,"");e!=nil{return bankSSOError()}
  return sendJSON(w,http.StatusOK,map[string]bool{"ok":true})
 }
 if body.Action=="enable"||body.Action=="save" {
  if configured&&(body.Action=="save"||c.issuer!=requested.issuer||c.client!=requested.client){row,e:=bankRead(db,c,false);if e==nil&&row.Enabled{return bankSSOError()}}
  c=requested
  if !bankMode(body.Mode,body.Claim,body.Scope)||(body.Mode=="personnel"&&!body.Approved){return bankSSOError()}
  secret:=body.Secret
  if secret=="" {row,e:=bankRead(db,c,false);if e!=nil{return bankSSOError()};secret,e=bankOpen(c,row.Secret);if e!=nil{return bankSSOError()}}
  if secret==""||len(secret)>4096||strings.ContainsAny(secret,"\x00\r\n"){return bankSSOError()}
  if _,_,_,e=bankOIDC(r.Context(),c,secret);e!=nil{return bankSSOError()}
  if sealed,e=bankSeal(c,secret);e!=nil{return bankSSOError()}
 }
 e=db.Transaction(func(tx *storage.Connection)error{
  // Serialize configuration mutations and mapping changes, never change an active provider implicitly.
  if e=tx.RawQuery("SELECT pg_advisory_xact_lock(722021028)").Exec();e!=nil{return e}
  current,currentOK:=bankSSOConfiguration(tx)
  if (body.Action=="enable"||body.Action=="save")&&currentOK&&(body.Action=="save"||current.issuer!=c.issuer||current.client!=c.client){row,err:=bankRead(tx,current,true);if err==nil&&row.Enabled{return bankSSOError()}}
  if (body.Action=="link"||body.Action=="unlink")&&(!currentOK||!configured||current.issuer!=c.issuer||current.client!=c.client){return bankSSOError()}
  switch body.Action {
  case "enable","save":
   if e=tx.RawQuery("INSERT INTO auth.spark_bank_sso_config(singleton,issuer,client_id,secret_cipher,enabled,generation,identity_mode,claim_name,identity_scope) VALUES(true,?,?,?,?,gen_random_uuid(),?,?,?) ON CONFLICT(singleton) DO UPDATE SET issuer=excluded.issuer,client_id=excluded.client_id,secret_cipher=excluded.secret_cipher,enabled=excluded.enabled,generation=gen_random_uuid(),identity_mode=excluded.identity_mode,claim_name=excluded.claim_name,identity_scope=excluded.identity_scope",c.issuer,c.client,sealed,body.Action=="enable",body.Mode,body.Claim,body.Scope).Exec();e!=nil{return e}
  case "disable":
   if e=tx.RawQuery("UPDATE auth.spark_bank_sso_config SET enabled=false,generation=gen_random_uuid() WHERE singleton").Exec();e!=nil{return e}
  case "link":
   uid,e:=uuid.FromString(body.UserID);if e!=nil||uid==uuid.Nil||body.Subject==""||len(body.Subject)>255||strings.ContainsAny(body.Subject,"\x00\r\n"){return bankSSOError()}
   user,e:=models.FindUserByID(tx,uid);if e!=nil||user.IsBanned()||user.DeletedAt!=nil||!bankActiveProfile(tx,user.ID){return bankSSOError()}
   // No implicit overwrite (including conflicting existing subject or user).
   lookup:=bankSubjectHash(c,body.Subject)
   if body.Mode=="personnel" {if !bankPersonnelPattern.MatchString(body.Subject){return bankSSOError()};lookup=bankPersonnelHash(c,body.Subject)}else if body.Mode!="subject"{return bankSSOError()}
   if e=tx.RawQuery("INSERT INTO auth.spark_bank_sso_links(issuer,client_id,identity_mode,subject_hash,user_id) VALUES(?,?,?,?,?)",c.issuer,c.client,body.Mode,lookup,uid).Exec();e!=nil{return bankSSOError()}
  case "unlink":
   if body.Mode!="subject"&&body.Mode!="personnel"{return bankSSOError()}
   uid,e:=uuid.FromString(body.UserID);if e!=nil||uid==uuid.Nil{return bankSSOError()}
   if e=tx.RawQuery("DELETE FROM auth.spark_bank_sso_links WHERE issuer=? AND client_id=? AND identity_mode=? AND user_id=?",c.issuer,c.client,body.Mode,uid).Exec();e!=nil{return e}
  default:return bankSSOError()
  }
  return models.NewAuditLogEntry(a.config.AuditLog,r,tx,actor,models.UserModifiedAction,"",map[string]interface{}{"provider":"spark_bank_oidc","configuration_action":body.Action})
 });if e!=nil{return bankSSOError()}
 return sendJSON(w,http.StatusOK,map[string]bool{"ok":true})
}
