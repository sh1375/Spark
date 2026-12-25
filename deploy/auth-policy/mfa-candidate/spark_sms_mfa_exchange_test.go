package api
import "testing"
func TestSparkSmsExchangeProof(t *testing.T) {
  const valid = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  hash, ok := sparkSmsExchangeProofHash(valid)
  if !ok || hash != "4884fdaafea47c29fea7159d0daddd9c085d6200e1359e85bb81736af6b7c837" {
    t.Fatalf("valid synthetic proof hash mismatch")
  }
  for _, invalid := range []string{"","00","0123456789ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef","z123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"} {
    if _, ok := sparkSmsExchangeProofHash(invalid); ok { t.Fatal("malformed proof accepted") }
  }
}
