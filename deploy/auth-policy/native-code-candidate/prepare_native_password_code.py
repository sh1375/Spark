"""Apply candidate-only native password code flow to exactly pinned upstream GoTrue."""
import subprocess,sys
from pathlib import Path
src=Path(sys.argv[1]).resolve(); candidate=Path(__file__).parent
head=subprocess.check_output(["git","-C",str(src),"rev-parse","HEAD"],text=True).strip()
if head!="2732acc2ae3ded09b71f5964decc631b8a2fe6bb": raise SystemExit("Incorrect upstream")
def exact(s,old,new):
    if s.count(old)!=1: raise SystemExit("Native code patch anchor missing or duplicate")
    return s.replace(old,new,1)
token=src/"internal/api/token.go"
s=token.read_text()
s=exact(s,'case "password":\n\t\t// set above','case "password":\n\t\tif sparkPasswordCodeEnabled() { return sparkPasswordCodeUnavailable() }\n\t\t// set above')
s=exact(s,'''func (a *API) ResourceOwnerPasswordGrant(ctx context.Context, w http.ResponseWriter, r *http.Request) error {
	db := a.db.WithContext(ctx)

	params := &PasswordGrantParams{}
	if err := retrieveRequestParams(r, params); err != nil {
		return err
	}
''','''func (a *API) ResourceOwnerPasswordGrant(ctx context.Context, w http.ResponseWriter, r *http.Request) error {
	if sparkPasswordCodeEnabled() { return sparkPasswordCodeUnavailable() }
	params := &PasswordGrantParams{}
	if err := retrieveRequestParams(r, params); err != nil { return err }
	return a.sparkAuthenticatePassword(ctx,w,r,params,nil)
}

func (a *API) sparkAuthenticatePassword(ctx context.Context,w http.ResponseWriter,r *http.Request,params *PasswordGrantParams,code *sparkPasswordCodeAuthorizeRequest) error {
	db := a.db.WithContext(ctx)
''')
s=exact(s,'''	var token *AccessTokenResponse
	err = db.Transaction(func(tx *storage.Connection) error {
		// A password change updates the hash''','''	if code != nil {
		return a.sparkCreatePasswordCode(ctx,w,r,user,verifiedHash,provider,code)
	}
	var token *AccessTokenResponse
	err = db.Transaction(func(tx *storage.Connection) error {
		// A password change updates the hash''')
api=src/"internal/api/api.go"; routes=api.read_text()
routes=exact(routes,'\t\tr.With(api.verifyCaptcha).Post("/token", api.Token)','''		r.With(api.verifyCaptcha).Post("/token", api.Token)
		r.With(api.verifyCaptcha).Post("/spark/native-password/authorize", api.sparkAuthorizePassword)
		r.Post("/spark/native-password/exchange", api.sparkExchangePasswordCode)''')
helpers=src/"internal/api/helpers.go"
parser=exact(helpers.read_text(),'\t\tPKCEGrantParams |\n','\t\tPKCEGrantParams |\n\t\tsparkPasswordCodeAuthorizeRequest |\n\t\tsparkPasswordCodeExchangeRequest |\n')
targets={
    token:s,api:routes,helpers:parser,
    src/"internal/api/spark_native_password_code.go":(candidate/"spark_native_password_code.go").read_text(),
    src/"internal/api/spark_native_password_code_test.go":(candidate/"spark_native_password_code_test.go").read_text(),
    src/"migrations/20261226190000_spark_password_code.up.sql":(candidate/"spark_password_code.up.sql").read_text(),
}
for p in targets:
    if p not in (token,api,helpers) and p.exists(): raise SystemExit("Native code candidate target exists")
for p,text in targets.items(): p.write_text(text,encoding="utf-8")
