"""Apply the auditable offline policy to exactly the approved GoTrue source."""
import json,re,subprocess,sys
from pathlib import Path
src=Path(sys.argv[1]).resolve()
spark=Path(sys.argv[2]).resolve()
commit=subprocess.check_output(["git","-C",str(src),"rev-parse","HEAD"],text=True).strip()
if commit!="2732acc2ae3ded09b71f5964decc631b8a2fe6bb":
    raise SystemExit("Incorrect upstream source")
text=(spark/"supabase/functions/_shared/commonPasswords.ts").read_text()
m=re.search(r"export const commonPasswords = (\[.*\]) as const;",text)
if not m: raise SystemExit("Cannot read pinned common-password data")
words=json.loads(m[1])
if len(words)!=4000 or len(set(words))!=4000 or any(not 8<=len(p) or len(p.encode())>72 or "\n" in p or "\r" in p for p in words):
    raise SystemExit("Invalid blocklist")
context_text=(spark/"supabase/functions/_shared/contextPasswords.ts").read_text()
context_match=re.search(r"export const contextPasswords = (\[.*\]) as const;",context_text)
if not context_match: raise SystemExit("Cannot read organization password words")
context_words=json.loads(context_match[1])
if not context_words or len(context_words)!=len(set(context_words)) or any(not isinstance(p,str) or not p or "\n" in p or "\r" in p for p in context_words): raise SystemExit("Invalid context password list")
api=src/"internal/api"
target=api/"password.go"
original=target.read_text()
anchor="\tvar messages, reasons []string\n"
if original.count(anchor)!=1 or "sparkCommonPassword(" in original:
    raise SystemExit("Upstream password check changed")
if original.count("const MaxPasswordLength = 72")!=1 or original.count("if len(password) > MaxPasswordLength {")!=1: raise SystemExit("Upstream password maximum changed")
original=original.replace("const MaxPasswordLength = 72", "const MaxPasswordLength = 256").replace("if len(password) > MaxPasswordLength {", "if !utf8.ValidString(password) || utf8.RuneCountInString(password) > MaxPasswordLength || len(password) > 1024 {")
target.write_text(original.replace(anchor,anchor+'''
	if sparkCommonPassword(password) {
		reasons = append(reasons, "pwned")
		messages = append(messages, "Password is commonly used, please choose a different one.")
	}
'''))
(api/"spark_common_passwords.txt").write_text("\n".join(words)+"\n",encoding="utf-8")
(api/"spark_context_passwords.txt").write_text("\n".join(context_words)+"\n",encoding="utf-8")
(api/"spark_password_policy.go").write_text('''package api

import (
	_ "embed"
	"strings"
	"unicode"
)

//go:embed spark_common_passwords.txt
var sparkCommonPasswords string
//go:embed spark_context_passwords.txt
var sparkContextPasswords string

var sparkBlocked = func() map[string]struct{} {
	values := make(map[string]struct{}, 4000)
	for _, password := range strings.Split(strings.TrimSuffix(sparkCommonPasswords, "\\n"), "\\n") {
		values[password] = struct{}{}
	}
	if len(values) != 4000 {
		panic("Invalid Spark offline password list")
	}
	return values
}()

func sparkCommonPassword(password string) bool {
	_, blocked := sparkBlocked[password]
	if blocked { return true }
	folded := strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || strings.ContainsRune("\\u200c\\u200d\\ufeff._@!#-",r) { return -1 }
		if r == 'ي' { return 'ی' }
		if r == 'ك' { return 'ک' }
		return unicode.ToLower(r)
	}, password)
	folded = strings.TrimFunc(folded, func(r rune) bool { return (r >= '0' && r <= '9') || (r >= '۰' && r <= '۹') || (r >= '٠' && r <= '٩') })
	for _, word := range strings.Split(strings.TrimSuffix(sparkContextPasswords, "\\n"), "\\n") {
		if folded == word { return true }
	}
	return false
}
''')
(api/"spark_password_policy_test.go").write_text('''package api
import "testing"
func TestSparkCommonPasswordList(t *testing.T) {
	if len(sparkBlocked) != 4000 || !sparkCommonPassword("12345678") || !sparkCommonPassword("ShahrMeeting2026!") || !sparkCommonPassword("بانک شهر۱۴۰۵") || !sparkCommonPassword("بانك‌ شهر۱۴۰۵!") || !sparkCommonPassword("ShahrMeetingAdmin2026!") || !sparkCommonPassword("مدير امنيت۱۴۰۵!") || sparkCommonPassword("spark-synthetic-not-a-real-credential-20261225") {
		t.Fatal("invalid blocklist policy")
	}
}
''')

# New credentials use the upstream-supported PHC Argon2id format. Existing
# bcrypt/Scrypt/Argon hashes remain verifiable; bcrypt cannot truncate inputs.
crypto_file=src/"internal/crypto/password.go"
crypto_source=crypto_file.read_text()
begin="func GenerateFromPassword(ctx context.Context, password string) (string, error) {"
end="func GeneratePassword(requiredChars []string, length int) string {"
if crypto_source.count(begin)!=1 or crypto_source.count(end)!=1 or crypto_source.count("// assume bcrypt")!=1:
    raise SystemExit("Upstream crypto implementation changed")
crypto_source=crypto_source.replace('"crypto/aes"', '"crypto/aes"\n\t"crypto/rand"').replace('"strings"', '"strings"\n\t"unicode/utf8"')
crypto_source=crypto_source.replace("// assume bcrypt", "// assume bcrypt; reject overlong legacy inputs rather than silently accepting a prefix\n\tif len(password) > 72 { return bcrypt.ErrMismatchedHashAndPassword }")
start=crypto_source.index(begin)
finish=crypto_source.index(end)
crypto_source=crypto_source[:start]+'''// Bound aggregate memory pressure from new password hashing jobs.
var sparkArgonSlots = make(chan struct{}, 4)

func sparkAcquireArgon(ctx context.Context) error {
    select {
    case sparkArgonSlots <- struct{}{}: return nil
    case <-ctx.Done(): return ctx.Err()
    }
}
func sparkReleaseArgon() { <-sparkArgonSlots }

func GenerateFromPassword(ctx context.Context, password string) (string, error) {
    if !utf8.ValidString(password) || utf8.RuneCountInString(password) > 256 || len(password) > 1024 {
        return "", errors.New("crypto: password exceeds supported length")
    }
    memory, rounds := uint32(19*1024), uint32(2)
    if PasswordHashCost == QuickHashCost {
        memory, rounds = 1024, 1
    }
    salt := make([]byte, 16)
    if _, err := rand.Read(salt); err != nil { return "", err }
    if err := sparkAcquireArgon(ctx); err != nil { return "", err }
    defer sparkReleaseArgon()
    attributes := []attribute.KeyValue{
        attribute.String("alg", "argon2id"),
        attribute.Int64("m", int64(memory)),
        attribute.Int64("t", int64(rounds)),
        attribute.Int("p", 1),
    }
    generateFromPasswordSubmittedCounter.Add(ctx, 1, metric.WithAttributes(attributes...))
    defer generateFromPasswordCompletedCounter.Add(ctx, 1, metric.WithAttributes(attributes...))
    digest := argon2.IDKey([]byte(password), salt, rounds, memory, 1, 32)
    return fmt.Sprintf("$argon2id$v=19$m=%d,t=%d,p=1$%s$%s", memory, rounds, base64.RawStdEncoding.EncodeToString(salt), base64.RawStdEncoding.EncodeToString(digest)), nil
}

''' + crypto_source[finish:]
# Use the same concurrency bound during verification of existing Argon2 hashes.
compare_anchor="\tinput, err := ParseArgon2Hash(hash)\n\tif err != nil {\n\t\treturn err\n\t}\n"
if crypto_source.count(compare_anchor)!=1: raise SystemExit("Upstream Argon2 verifier changed")
crypto_source=crypto_source.replace(compare_anchor, compare_anchor+"\tif err := sparkAcquireArgon(ctx); err != nil { return err }\n\tdefer sparkReleaseArgon()\n")
crypto_file.write_text(crypto_source)
(src/"internal/crypto/spark_argon2_policy_test.go").write_text('''package crypto
import (
    "context"
    "strings"
    "testing"
    "golang.org/x/crypto/bcrypt"
)
func TestSparkArgon2PasswordPolicy(t *testing.T) {
    ctx := context.Background()
    old := PasswordHashCost
    PasswordHashCost = DefaultHashCost
    defer func(){ PasswordHashCost=old }()
    password := strings.Repeat("ش",64)
    first, err := GenerateFromPassword(ctx,password)
    if err != nil || !strings.HasPrefix(first,"$argon2id$v=19$m=19456,t=2,p=1$") { t.Fatalf("Argon2id format: %v",err) }
    second, err := GenerateFromPassword(ctx,password)
    if err != nil || first==second { t.Fatal("independent salt required") }
    if err:=CompareHashAndPassword(ctx,first,password); err!=nil { t.Fatal(err) }
    if err:=CompareHashAndPassword(ctx,first,password+"x"); err==nil { t.Fatal("wrong password accepted") }
    if _, err:=GenerateFromPassword(ctx,strings.Repeat("ش",257)); err==nil { t.Fatal("unbounded input") }
    legacy, err:=bcrypt.GenerateFromPassword([]byte(strings.Repeat("a",72)), bcrypt.MinCost)
    if err!=nil { t.Fatal(err) }
    if err:=CompareHashAndPassword(ctx,string(legacy),strings.Repeat("a",72)); err!=nil { t.Fatal(err) }
    if err:=CompareHashAndPassword(ctx,string(legacy),strings.Repeat("a",72)+"x"); err==nil { t.Fatal("legacy truncation") }
}
''')

print("Prepared exact upstream with Argon2id, contextual words and 4000 offline entries")

# Native Auth server can use TLS directly. Both paths remain buildable while
# the coordinated client/gateway cutover is prepared. When TLS is required
# or configured incompletely, there is no plaintext fallback.
serve_file=src/"cmd/serve_cmd.go"
serve_source=serve_file.read_text()
anchor="\terr = httpSrv.Serve(listener)"
if serve_source.count(anchor)!=1 or serve_source.count('\t"net/http"')!=1:
    raise SystemExit("Upstream Auth listener changed")
serve_source=serve_source.replace('\t"net/http"','\t"net/http"\n\t"crypto/tls"\n\t"os"',1)
serve_source=serve_source.replace(anchor,'''\tcertFile, keyFile := os.Getenv("SPARK_AUTH_TLS_CERT_FILE"), os.Getenv("SPARK_AUTH_TLS_KEY_FILE")
\trequireTLS := os.Getenv("SPARK_AUTH_TLS_REQUIRED")
\tif requireTLS != "" && requireTLS != "true" && requireTLS != "false" {
\t\tlog.Fatal("invalid Auth TLS policy")
\t}
\tif certFile != "" || keyFile != "" || requireTLS == "true" {
\t\tif certFile == "" || keyFile == "" {
\t\t\tlog.Fatal("required Auth TLS configuration unavailable")
\t\t}
\t\thttpSrv.TLSConfig = &tls.Config{
\t\t\tMinVersion: tls.VersionTLS12,
\t\t\tCipherSuites: []uint16{
\t\t\t\ttls.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256, tls.TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384,
\t\t\t\ttls.TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256, tls.TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384,
\t\t\t},
\t\t}
\t\terr = httpSrv.ServeTLS(listener, certFile, keyFile)
\t} else {
\t\terr = httpSrv.Serve(listener)
\t}''',1)
serve_file.write_text(serve_source)
# Local health probe performs strict certificate and hostname validation.
health_dir=src/"cmd/spark-auth-health"
health_dir.mkdir(exist_ok=False)
(health_dir/"main.go").write_text('''package main
import (
    "crypto/tls"
    "crypto/x509"
    "net/http"
    "os"
    "time"
)
func main() {
    pem, err := os.ReadFile("/run/spark-auth-tls/ca.crt")
    if err != nil { os.Exit(1) }
    roots := x509.NewCertPool()
    if !roots.AppendCertsFromPEM(pem) { os.Exit(1) }
    transport := &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}}
    client := &http.Client{Transport: transport, Timeout: 4*time.Second,
      CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
    res, err := client.Get("https://localhost:9999/health")
    if err != nil { os.Exit(1) }
    defer res.Body.Close()
    if res.StatusCode != 200 { os.Exit(1) }
}
''')
print("Prepared optional, fail-closed native Auth TLS and strict health client")
