"""Candidate TOTP token-generation barrier for audited GoTrue v2.198.0.
Not a complete ASVS 7.2.4 fix; SMS exchange not implemented. Never apply to production.
"""
from pathlib import Path
import subprocess,sys

PIN="387e91f37e00b64b9060352988066bbb685f6e45"
FILES=(
 "internal/models/sessions.go","internal/models/user.go","internal/api/auth.go",
 "internal/api/token.go","internal/tokens/service.go","internal/hooks/v0hooks/v0hooks.go",
)
CLAIM='\tSparkAuthGeneration int64 `json:"spark_auth_generation,omitempty"`\n'
FIELD='\tSparkAuthGeneration int64 `json:"-" db:"spark_auth_generation"`\n'
MIGRATION="migrations/20261225180000_spark_auth_generation.up.sql"
NATIVE_MIG="""/* auth_migration: 20261225180000 */
ALTER TABLE {{ index .Options "Namespace" }}.sessions
  ADD COLUMN spark_auth_generation bigint NOT NULL DEFAULT 0
  CHECK (spark_auth_generation >= 0);
"""
HELPER="""package api

import (
  "fmt"
)

const sparkMaxAuthGeneration = int64(1<<63-1)

// The generation is authoritative only because it is read from the locked native
// session and carried by the signed access token. Compatibility generation zero
// permits existing JWTs that do not yet have the new claim.
func sparkAuthenticationGenerationMatches(claim, stored int64) bool {
  return claim >= 0 && stored >= 0 && claim == stored
}

func sparkNextAuthenticationGeneration(current int64) (int64, error) {
  if current < 0 || current == sparkMaxAuthGeneration {
    return 0, fmt.Errorf("invalid Spark authentication generation")
  }
  return current + 1, nil
}
"""
TEST="""package api
import (
  "testing"
)
func TestSparkAuthenticationGeneration(t *testing.T) {
  if !sparkAuthenticationGenerationMatches(0,0) || sparkAuthenticationGenerationMatches(0,1) || sparkAuthenticationGenerationMatches(1,0) || sparkAuthenticationGenerationMatches(-1,-1) {
    t.Fatal("incorrect generation validation")
  }
  next,err := sparkNextAuthenticationGeneration(0)
  if err != nil || next != 1 || !sparkAuthenticationGenerationMatches(1,next) || sparkAuthenticationGenerationMatches(0,next) {
    t.Fatal("rotation did not invalidate previous generation")
  }
  if _,err := sparkNextAuthenticationGeneration(sparkMaxAuthGeneration); err == nil { t.Fatal("overflow accepted") }
  if _,err := sparkNextAuthenticationGeneration(-1); err == nil { t.Fatal("invalid generation accepted") }
}
"""
def exact(s,old,new,path):
    if s.count(old)!=1:
        raise ValueError(f"{path}: reviewed anchor expected exactly once")
    return s.replace(old,new,1)

def apply(files):
    out=dict(files)
    # Model column and both verifier/issuer claim structs.
    p="internal/models/sessions.go"
    out[p]=exact(out[p],'\tRefreshTokenHmacKey *string `json:"-" db:"refresh_token_hmac_key"`\n',FIELD+'\tRefreshTokenHmacKey *string `json:"-" db:"refresh_token_hmac_key"`\n',p)
    for p in ("internal/tokens/service.go","internal/hooks/v0hooks/v0hooks.go"):
        # Claim struct has a unique SessionId field in these pinned sources.
        a='\tSessionId                     string                 `json:"session_id,omitempty"`\n'
        out[p]=exact(out[p],a,a+CLAIM,p)
    p="internal/tokens/service.go"
    a='\t\tSessionId:                     sid,\n'
    out[p]=exact(out[p],a,a+'\t\tSparkAuthGeneration: session.SparkAuthGeneration,\n',p)
    # Custom access-token hooks cannot remove or change the issuer-owned claim.
    a='\t\tgotrueClaims = jwt.MapClaims(output.Claims)\n'
    out[p]=exact(out[p],a,'\t\toutput.Claims["spark_auth_generation"] = session.SparkAuthGeneration\n'+a,p)
    p="internal/api/auth.go"
    a='\t\tctx = withSession(ctx, session)\n'
    out[p]=exact(out[p],a,'''		if !sparkAuthenticationGenerationMatches(claims.SparkAuthGeneration, session.SparkAuthGeneration) {
			return ctx, apierrors.NewForbiddenError(apierrors.ErrorCodeBadJWT, "Session token has been superseded")
		}
'''+a,p)
    # Lock-aware old legacy refresh rejection. After first MFA transition the
    # issuer uses a freshly keyed HMAC refresh, so no legacy token can be valid.
    p="internal/models/user.go"
    a='\treturn user, refreshToken, session, nil\n}\n\n// FindUsersInAudience'
    out[p]=exact(out[p],a,'''	if session != nil && session.SparkAuthGeneration != 0 {
		return nil, nil, nil, RefreshTokenNotFoundError{}
	}

'''+a,p)
    p="internal/api/token.go"
    s=out[p]; start=s.index('func (a *API) updateMFASessionAndClaims(')
    scope=s[start:]
    old=scope.index('\t\t// issue a new refresh token on successful verification\n')
    end=scope.index('\n\t\taal, _, terr := session.CalculateAALAndAMR(user)',old)
    if scope.count('// issue a new refresh token on successful verification')!=1:
        raise ValueError(f"{p}: MFA refresh anchor ambiguous")
    replacement="""		// All credentials issued before this successful authentication event must
		// become invalid, independently of the ordinary refresh reuse interval.
		// The native session row is locked; recheck the JWT generation under lock.
		if !sparkAuthenticationGenerationMatches(currentClaims.SparkAuthGeneration, session.SparkAuthGeneration) {
			return apierrors.NewForbiddenError(apierrors.ErrorCodeBadJWT, "Session token has been superseded")
		}
		nextGeneration, terr := sparkNextAuthenticationGeneration(session.SparkAuthGeneration)
		if terr != nil {
			return apierrors.NewInternalServerError("Invalid authentication generation").WithInternalError(terr)
		}
		session.SparkAuthGeneration = nextGeneration
		// A new HMAC key creates a hard refresh barrier. A counter-only increment
		// can still be accepted by general concurrent refresh grace. Old legacy
		// tokens are separately rejected for generation > 0 in native lookup.
		if terr = session.SetupRefreshTokenData(config.Security.DBEncryption); terr != nil {
			return apierrors.NewInternalServerError("Failed to rotate refresh token key").WithInternalError(terr)
		}
		signingKey, _, terr := session.GetRefreshTokenHmacKey(config.Security.DBEncryption)
		if terr != nil {
			return apierrors.NewInternalServerError("Failed to get rotated refresh token key").WithInternalError(terr)
		}
		issuedRefreshToken = (&crypto.RefreshToken{
			Version: 0,
			SessionID: session.ID,
			Counter: *session.RefreshTokenCounter,
		}).Encode(signingKey)
		if terr = tx.UpdateOnly(session, "spark_auth_generation", "refresh_token_hmac_key", "refresh_token_counter"); terr != nil {
			return apierrors.NewInternalServerError("Failed to persist authentication generation").WithInternalError(terr)
		}
"""
    out[p]=s[:start]+scope[:old]+replacement+scope[end:]
    out[MIGRATION]=NATIVE_MIG
    out["internal/api/spark_auth_generation.go"]=HELPER
    out["internal/api/spark_auth_generation_test.go"]=TEST
    return out

def main():
    src=Path(sys.argv[1]).resolve()
    if subprocess.check_output(["git","-C",str(src),"rev-parse","HEAD"],text=True).strip()!=PIN:
        raise SystemExit("Incorrect upstream source")
    patched=apply({p:(src/p).read_text() for p in FILES})
    for p in (MIGRATION,"internal/api/spark_auth_generation.go","internal/api/spark_auth_generation_test.go"):
        if (src/p).exists():raise SystemExit("Candidate source already exists; use fresh checkout")
    for p,s in patched.items():(src/p).write_text(s,encoding="utf-8")
    print("Prepared exact pinned TOTP generation CANDIDATE; native tests required")

if __name__=="__main__":main()
