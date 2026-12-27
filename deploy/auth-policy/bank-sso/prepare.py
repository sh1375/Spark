#!/usr/bin/env python3
"""Add the opt-in bank OIDC relying party to the pinned native Auth engine."""
import subprocess,sys
from pathlib import Path
src=Path(sys.argv[1]).resolve(); here=Path(__file__).parent
if subprocess.check_output(["git","-C",str(src),"rev-parse","HEAD"],text=True).strip()!="2732acc2ae3ded09b71f5964decc631b8a2fe6bb": raise SystemExit("Incorrect upstream")
api=src/"internal/api/api.go"; text=api.read_text()
anchor='\t\tr.Post("/spark/native-password/exchange", api.sparkExchangePasswordCode)'
if text.count(anchor)!=1: raise SystemExit("Bank SSO native route anchor changed")
text=text.replace(anchor,anchor+'''
		r.Get("/spark/bank-sso/status", api.sparkBankSSOStatus)
		r.Post("/spark/bank-sso/start", api.sparkBankSSOStart)
		r.Get("/spark/bank-sso/callback", api.sparkBankSSOCallback)
		r.Post("/spark/bank-sso/exchange", api.sparkBankSSOExchange)
		r.Post("/spark/bank-sso/admin", api.sparkBankSSOAdmin)''')
targets={
 src/"internal/api/spark_bank_sso.go":here/"spark_bank_sso.go",
 src/"internal/api/spark_bank_sso_test.go":here/"spark_bank_sso_test.go",
 src/"migrations/20261227190000_spark_bank_sso.up.sql":here/"spark_bank_sso.up.sql",
}
for target,source in targets.items():
 if target.exists(): raise SystemExit("SSO target already exists")
 target.write_text(source.read_text(),encoding="utf-8")
api.write_text(text,encoding="utf-8")
