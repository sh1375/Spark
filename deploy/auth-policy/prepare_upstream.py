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
		if unicode.IsSpace(r) || strings.ContainsRune("._@!#-",r) { return -1 }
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
	if len(sparkBlocked) != 4000 || !sparkCommonPassword("12345678") || !sparkCommonPassword("ShahrMeeting2026!") || !sparkCommonPassword("بانک شهر۱۴۰۵") || sparkCommonPassword("spark-synthetic-not-a-real-credential-20261225") {
		t.Fatal("invalid blocklist policy")
	}
}
''')
print("Prepared exact upstream with 4000 offline entries")
