package api

import (
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "io"
  "net/http"
  "strings"

  "github.com/supabase/auth/internal/api/apierrors"
  "github.com/supabase/auth/internal/crypto"
  "github.com/supabase/auth/internal/models"
  "github.com/supabase/auth/internal/storage"
  "github.com/supabase/auth/internal/tokens"
)

// This endpoint is a staged candidate for Spark's application-managed SMS MFA.
// It does not mark the native session AAL2: the generation-bound Spark grant is
// the second-factor result. A high-entropy proof from the successful OTP consume
// must be redeemed once in the same transaction as refresh/access rotation.
type sparkSmsExchangeParams struct {
  Proof string `json:"proof"`
}

func sparkSmsExchangeProofHash(proof string) (string, bool) {
  if len(proof) != 64 || strings.ToLower(proof) != proof { return "", false }
  raw, err := hex.DecodeString(proof)
  if err != nil || len(raw) != 32 { return "", false }
  digest := sha256.Sum256(raw)
  return hex.EncodeToString(digest[:]), true
}

// Use a dedicated strict parser instead of expanding GoTrue's generic
// RequestParams union. Endpoint accepts a single bounded JSON object only.
func sparkReadSmsExchangeProof(r io.Reader) (string, bool) {
  var params sparkSmsExchangeParams
  decoder := json.NewDecoder(r)
  decoder.DisallowUnknownFields()
  if err := decoder.Decode(&params); err != nil { return "", false }
  if err := decoder.Decode(&struct{}{}); err != io.EOF { return "", false }
  return sparkSmsExchangeProofHash(params.Proof)
}

func (a *API) SparkSmsMfaExchange(w http.ResponseWriter, r *http.Request) error {
  w.Header().Set("Cache-Control", "no-store")
  w.Header().Set("Pragma", "no-cache")
  w.Header().Set("X-Content-Type-Options", "nosniff")
  r.Body = http.MaxBytesReader(w, r.Body, 2048)
  proofHash, ok := sparkReadSmsExchangeProof(r.Body)
  if !ok {
    return apierrors.NewBadRequestError(apierrors.ErrorCodeValidationFailed, "Invalid MFA exchange request")
  }
  ctx := r.Context()
  user := getUser(ctx)
  originalSession := getSession(ctx)
  claims := getClaims(ctx)
  if user == nil || originalSession == nil || claims == nil {
    return apierrors.NewForbiddenError(apierrors.ErrorCodeBadJWT, "MFA exchange denied")
  }
  // Native auth middleware already verifies the signed old access JWT. Recheck
  // the generation in the same transaction and row lock that advances it.
  var response *AccessTokenResponse
  db := a.db.WithContext(ctx)
  err := db.Transaction(func(tx *storage.Connection) error {
    session, terr := models.FindSessionByID(tx, originalSession.ID, true)
    if terr != nil || session == nil || session.UserID != user.ID || session.OAuthClientID != nil ||
       !sparkAuthenticationGenerationMatches(claims.SparkAuthGeneration, session.SparkAuthGeneration) {
      return apierrors.NewForbiddenError(apierrors.ErrorCodeBadJWT, "MFA exchange denied")
    }
    next, terr := sparkNextAuthenticationGeneration(session.SparkAuthGeneration)
    if terr != nil {
      return apierrors.NewForbiddenError(apierrors.ErrorCodeBadJWT, "MFA exchange denied")
    }
    if terr = tx.Load(user, "Identities"); terr != nil {
      return apierrors.NewInternalServerError("Failed to load MFA session")
    }
    // Only the native auth database role can execute this function. It validates
    // and consumes the proof, and creates a grant for NEXT generation, not old.
    // Any failure aborts the entire issuer transaction including grant issuance.
    if terr = tx.RawQuery("SELECT public.spark_activate_sms_mfa_exchange_native_v1(?, ?, ?, ?, ?)", user.ID, session.ID, session.SparkAuthGeneration, next, proofHash).Exec(); terr != nil {
      return apierrors.NewForbiddenError(apierrors.ErrorCodeBadJWT, "MFA exchange denied")
    }
    session.SparkAuthGeneration = next
    if terr = session.SetupRefreshTokenData(a.config.Security.DBEncryption); terr != nil {
      return apierrors.NewInternalServerError("Failed to rotate MFA session")
    }
    signingKey, _, terr := session.GetRefreshTokenHmacKey(a.config.Security.DBEncryption)
    if terr != nil {
      return apierrors.NewInternalServerError("Failed to rotate MFA session")
    }
    issuedRefresh := (&crypto.RefreshToken{
      Version: 0,
      SessionID: session.ID,
      Counter: *session.RefreshTokenCounter,
    }).Encode(signingKey)
    if terr = tx.UpdateOnly(session, "spark_auth_generation", "refresh_token_hmac_key", "refresh_token_counter"); terr != nil {
      return apierrors.NewInternalServerError("Failed to rotate MFA session")
    }
    // Preserve native AAL and AMR: SMS is separately proven by Spark's
    // canonical generation-bound grant. The issuer, not Edge/client, signs.
    signed, expiresAt, terr := a.tokenService.GenerateAccessToken(r, tx, tokens.GenerateAccessTokenParams{
      User: user,
      SessionID: &session.ID,
      AuthenticationMethod: models.TokenRefresh,
    })
    if terr != nil {
      return apierrors.NewInternalServerError("Failed to issue MFA session")
    }
    // GenerateAccessToken returns the actual (possibly low-AAL-shortened)
    // Unix expiry as int64. Convert only after checking against configured int TTL.
    expiresIn := expiresAt-a.Now().Unix()
    if expiresIn <= 0 || expiresIn > int64(a.config.JWT.Exp) {
      return apierrors.NewInternalServerError("Invalid MFA session expiry")
    }
    response = &tokens.AccessTokenResponse{
      Token: signed, TokenType: "bearer", ExpiresIn: int(expiresIn),
      ExpiresAt: expiresAt, RefreshToken: issuedRefresh, User: user,
    }
    return nil
  })
  if err != nil { return err }
  return sendJSON(w, http.StatusOK, response)
}
