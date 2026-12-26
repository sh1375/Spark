package api
import (
 "testing"
 "strings"
)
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

func TestSparkSmsExchangeProofJSON(t *testing.T) {
  const valid = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  good := "{\"proof\":\""+valid+"\"}"
  expected, _ := sparkSmsExchangeProofHash(valid)
  if actual, ok := sparkReadSmsExchangeProof(strings.NewReader(good)); !ok || actual != expected {
    t.Fatal("valid JSON proof rejected")
  }
  for _, invalid := range []string{"", "null", "[]", "{}", good+"{}", "{\"proof\":\""+valid+"\",\"extra\":true}"} {
    if _, ok := sparkReadSmsExchangeProof(strings.NewReader(invalid)); ok { t.Fatal("malformed exchange JSON accepted") }
  }
}
