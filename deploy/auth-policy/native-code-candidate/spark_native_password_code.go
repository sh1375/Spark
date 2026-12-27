package api

import (
 "context"
 "crypto/rand"
 "crypto/sha256"
 "crypto/subtle"
 "database/sql"
 "encoding/base64"
 "encoding/hex"
 "net/http"
 "net/url"
 "os"
 "regexp"
 "time"

 "github.com/gofrs/uuid"
 "github.com/pkg/errors"
 "github.com/supabase/auth/internal/api/apierrors"
 "github.com/supabase/auth/internal/metering"
 "github.com/supabase/auth/internal/models"
 "github.com/supabase/auth/internal/storage"
)

const sparkPasswordCodeTTL = 120 * time.Second

type sparkPasswordCodeConfig struct { client, redirect, key string }

func sparkPasswordCodeEnabled() bool { return os.Getenv("SPARK_NATIVE_PASSWORD_CODE_ENABLED") == "true" }

func sparkPasswordCodeConfiguration() (sparkPasswordCodeConfig, bool) {
 c:=sparkPasswordCodeConfig{os.Getenv("SPARK_NATIVE_PASSWORD_CODE_CLIENT"),os.Getenv("SPARK_NATIVE_PASSWORD_CODE_REDIRECT"),os.Getenv("SPARK_NATIVE_PASSWORD_CODE_KEY")}
 u,err:=url.Parse(c.redirect)
 key, kerr:=base64.RawURLEncoding.DecodeString(c.key)
 return c, sparkPasswordCodeEnabled() && err==nil && u.Scheme=="https" && u.Host!="" && u.User==nil && u.Fragment=="" && u.RawQuery=="" && u.Path!="" && kerr==nil && len(key)>=32 && base64.RawURLEncoding.EncodeToString(key)==c.key && sparkClientPattern.MatchString(c.client)
}

var sparkClientPattern=regexp.MustCompile("^[A-Za-z0-9._-]{1,128}$")
var sparkVerifierPattern=regexp.MustCompile("^[A-Za-z0-9._~-]{43,128}$")

func sparkCodeHash(s string) string { d:=sha256.Sum256([]byte(s)); return hex.EncodeToString(d[:]) }
func sparkCanonical32(s string) bool { b,e:=base64.RawURLEncoding.DecodeString(s); return e==nil && len(b)==32 && base64.RawURLEncoding.EncodeToString(b)==s }
func sparkVerifyChallenge(challenge, verifier string) bool {
 if !sparkCanonical32(challenge) || !sparkVerifierPattern.MatchString(verifier) { return false }
 d:=sha256.Sum256([]byte(verifier))
 return subtle.ConstantTimeCompare([]byte(challenge),[]byte(base64.RawURLEncoding.EncodeToString(d[:])))==1
}
func sparkOpaqueCode() (string,error) { var b [32]byte; if _,e:=rand.Read(b[:]);e!=nil{return "",e};return base64.RawURLEncoding.EncodeToString(b[:]),nil }

func sparkPasswordCodeInvalid() error { return apierrors.NewBadRequestError(apierrors.ErrorCodeInvalidCredentials,"invalid authorization code") }
func sparkPasswordCodeUnavailable() error { return apierrors.NewForbiddenError(apierrors.ErrorCodeInvalidCredentials,"native password authorization unavailable") }

func sparkAuthorizeInternal(r *http.Request) (sparkPasswordCodeConfig,error) {
 c,ok:=sparkPasswordCodeConfiguration()
 keys:=r.Header.Values("X-Spark-Native-Code-Key")
 if !ok || len(keys)!=1 || subtle.ConstantTimeCompare([]byte(keys[0]),[]byte(c.key))!=1 { return c,sparkPasswordCodeUnavailable() }
 return c,nil
}

type sparkPasswordCodeAuthorizeRequest struct {
 Email string `json:"email"`
 Phone string `json:"phone"`
 Password string `json:"password"`
 ClientID string `json:"client_id"`
 RedirectURI string `json:"redirect_uri"`
 State string `json:"state"`
 CodeChallenge string `json:"code_challenge"`
 CodeChallengeMethod string `json:"code_challenge_method"`
}
type sparkPasswordCodeExchangeRequest struct {
 Code string `json:"code"`
 Verifier string `json:"code_verifier"`
 ClientID string `json:"client_id"`
 RedirectURI string `json:"redirect_uri"`
 State string `json:"state"`
}
type sparkPasswordCodeRow struct {
 UserID uuid.UUID `db:"user_id"`
 Provider string `db:"provider"`
 ClientID string `db:"client_id"`
 RedirectURI string `db:"redirect_uri"`
 StateHash string `db:"state_hash"`
 Challenge string `db:"challenge"`
 PasswordGeneration string `db:"password_generation"`
 UserUpdatedAt time.Time `db:"user_updated_at"`
 ExpiresAt time.Time `db:"expires_at"`
 SessionID *uuid.UUID `db:"session_id"`
 ConsumedAt *time.Time `db:"consumed_at"`
}

// These endpoints are for the trusted Auth-origin gateway, not public SDKs.
// Public callers must not be forwarded to these endpoints in a deployment.
func (a *API) sparkAuthorizePassword(w http.ResponseWriter,r *http.Request) error {
 c,err:=sparkAuthorizeInternal(r);if err!=nil{return err}
 if err=a.performRateLimiting(a.limiterOpts.Token,r);err!=nil{return err}
 w.Header().Set("Cache-Control","no-store")
 r.Body=http.MaxBytesReader(w,r.Body,8192)
 var p sparkPasswordCodeAuthorizeRequest
 if err=retrieveRequestParams(r,&p);err!=nil{return err}
 if p.ClientID!=c.client || p.RedirectURI!=c.redirect || !sparkCanonical32(p.State) || p.CodeChallengeMethod!="S256" || !sparkCanonical32(p.CodeChallenge) || len(p.Password)==0 || len(p.Password)>4096 {
  return sparkPasswordCodeInvalid()
 }
 return a.sparkAuthenticatePassword(r.Context(),w,r,&PasswordGrantParams{Email:p.Email,Phone:p.Phone,Password:p.Password},&p)
}

// Called only after the same native credential checks/hooks as ordinary login.
// Issue a code under the user-row lock; no token or session exists yet.
func (a *API) sparkCreatePasswordCode(ctx context.Context,w http.ResponseWriter,r *http.Request,user *models.User,verifiedHash,provider string,p *sparkPasswordCodeAuthorizeRequest) error {
 code,err:=sparkOpaqueCode();if err!=nil{return apierrors.NewInternalServerError("authorization unavailable")}
 db:=a.db.WithContext(ctx)
 err=db.Transaction(func(tx *storage.Connection) error{
  currentHash,e:=user.LockEncryptedPassword(tx);if e!=nil{return e}
  if currentHash!=verifiedHash {return sparkPasswordCodeInvalid()}
  current,e:=models.FindUserByID(tx,user.ID);if e!=nil{return e}
  if current.IsBanned() || current.DeletedAt!=nil || provider==EmailProvider && !current.IsConfirmed() || provider==PhoneProvider && !current.IsPhoneConfirmed(){return sparkPasswordCodeInvalid()}
  // Keep expired rows for a bounded replay detection window; each issuance cleans at most 256.
  if e=tx.RawQuery("DELETE FROM auth.spark_password_codes WHERE code_hash IN (SELECT code_hash FROM auth.spark_password_codes WHERE expires_at < clock_timestamp()-interval '10 minutes' ORDER BY expires_at LIMIT 256 FOR UPDATE SKIP LOCKED)").Exec();e!=nil{return e}
  return tx.RawQuery("INSERT INTO auth.spark_password_codes (code_hash,user_id,provider,client_id,redirect_uri,state_hash,challenge,password_generation,user_updated_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?,clock_timestamp()+interval '120 seconds')",
   sparkCodeHash(code),user.ID,provider,p.ClientID,p.RedirectURI,sparkCodeHash(p.State),p.CodeChallenge,sparkCodeHash(currentHash),current.UpdatedAt).Exec()
 })
 if err!=nil{return err}
 return sendJSON(w,http.StatusOK,map[string]interface{}{"code":code,"expires_in":int(sparkPasswordCodeTTL.Seconds()),"state":p.State,"redirect_uri":p.RedirectURI,"client_id":p.ClientID})
}

func (a *API) sparkExchangePasswordCode(w http.ResponseWriter,r *http.Request) error {
 c,err:=sparkAuthorizeInternal(r);if err!=nil{return err}
 if err=a.performRateLimiting(a.limiterOpts.Token,r);err!=nil{return err}
 w.Header().Set("Cache-Control","no-store")
 r.Body=http.MaxBytesReader(w,r.Body,8192)
 var p sparkPasswordCodeExchangeRequest
 if err=retrieveRequestParams(r,&p);err!=nil{return err}
 if p.ClientID!=c.client || p.RedirectURI!=c.redirect || !sparkCanonical32(p.State) || !sparkCanonical32(p.Code) || !sparkVerifierPattern.MatchString(p.Verifier) {return sparkPasswordCodeInvalid()}
 db:=a.db.WithContext(r.Context())
 var token *AccessTokenResponse
 var grantParams models.GrantParams
 grantParams.FillGrantParams(r)
 headers:=make(http.Header)
 err=db.Transaction(func(tx *storage.Connection) error{
  var row sparkPasswordCodeRow
  digest:=sparkCodeHash(p.Code)
  e:=tx.RawQuery("SELECT user_id,provider,client_id,redirect_uri,state_hash,challenge,password_generation,user_updated_at,expires_at,session_id,consumed_at FROM auth.spark_password_codes WHERE code_hash=? FOR UPDATE",digest).First(&row)
  if e!=nil {if errors.Cause(e)==sql.ErrNoRows || models.IsNotFoundError(e){return sparkPasswordCodeInvalid()};return e}
  // Do not permit a wrong verifier/client/redirect/state to revoke a valid session.
  if row.ClientID!=p.ClientID || row.RedirectURI!=p.RedirectURI || subtle.ConstantTimeCompare([]byte(row.StateHash),[]byte(sparkCodeHash(p.State)))!=1 || !sparkVerifyChallenge(row.Challenge,p.Verifier){return sparkPasswordCodeInvalid()}
  if row.ConsumedAt!=nil {
   if row.SessionID==nil {return apierrors.NewInternalServerError("authorization state invalid")}
   if e=models.LogoutSession(tx,*row.SessionID);e!=nil{return e}
   return storage.NewCommitWithError(sparkPasswordCodeInvalid())
  }
  if !time.Now().Before(row.ExpiresAt){return sparkPasswordCodeInvalid()}
  user,e:=models.FindUserByID(tx,row.UserID);if e!=nil{return sparkPasswordCodeInvalid()}
  currentHash,e:=user.LockEncryptedPassword(tx);if e!=nil{return sparkPasswordCodeInvalid()}
  user,e=models.FindUserByID(tx,row.UserID);if e!=nil{return sparkPasswordCodeInvalid()}
  if subtle.ConstantTimeCompare([]byte(row.PasswordGeneration),[]byte(sparkCodeHash(currentHash)))!=1 || !user.UpdatedAt.Equal(row.UserUpdatedAt) || user.IsBanned() || user.DeletedAt!=nil || row.Provider==EmailProvider && !user.IsConfirmed() || row.Provider==PhoneProvider && !user.IsPhoneConfirmed(){return sparkPasswordCodeInvalid()}
  if e=models.NewAuditLogEntry(a.config.AuditLog,r,tx,user,models.LoginAction,"",map[string]interface{}{"provider":row.Provider,"flow":"spark_native_code"});e!=nil{return e}
  // PasswordGrant here is only the native AMR value; this is a code redemption path.
  token,e=a.tokenService.IssueRefreshToken(r,headers,tx,user,models.PasswordGrant,grantParams);if e!=nil{return e}
  sid,e:=uuid.FromString(headers.Get("sb-auth-session-id"));if e!=nil || sid==uuid.Nil{return apierrors.NewInternalServerError("authorization session invalid")}
  if e=tx.RawQuery("UPDATE auth.spark_password_codes SET consumed_at=clock_timestamp(),session_id=? WHERE code_hash=?",sid,digest).Exec();e!=nil{return e}
  return nil
 })
 if err!=nil{return err}
 if token==nil || token.User==nil{return apierrors.NewInternalServerError("authorization unavailable")}
 metering.RecordLogin(metering.LoginTypePassword,token.User.ID,&metering.LoginData{Provider:"spark_native_code"})
 return sendJSON(w,http.StatusOK,token)
}
