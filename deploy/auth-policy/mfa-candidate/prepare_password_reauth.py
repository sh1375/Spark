"""Pinned native password-reauthentication cutover; candidate only."""
from pathlib import Path
import subprocess,sys

PIN="2732acc2ae3ded09b71f5964decc631b8a2fe6bb"
PATCHES=[
  [
    "\taddingFirstPassword := params.Password != nil && *params.Password != \"\" && !user.HasPassword()\n",
    "\taddingFirstPassword := params.Password != nil && *params.Password != \"\" && !user.HasPassword()\n\t// Spark: only a verified reauthentication event terminates the current\n\t// native session together with all sibling sessions on password commit.\n\tsparkPasswordReauthenticated := false\n"
  ],
  [
    "\t\t\t\tif err := a.verifyReauthentication(params.Nonce, db, config, user); err != nil {\n\t\t\t\t\treturn err\n\t\t\t\t}\n",
    "\t\t\t\tif err := a.verifyReauthentication(params.Nonce, db, config, user); err != nil {\n\t\t\t\t\treturn err\n\t\t\t\t}\n\t\t\t\tsparkPasswordReauthenticated = *params.Password != \"\" && !addingFirstPassword && (session == nil || !session.IsRecovery())\n"
  ],
  [
    "\t\t\t\t\t\tif !isCurrentPasswordCorrect {\n\t\t\t\t\t\t\treturn apierrors.NewBadRequestError(apierrors.ErrorCodeCurrentPasswordMismatch, \"Current password required when setting new password.\")\n\t\t\t\t\t\t}\n",
    "\t\t\t\t\t\tif !isCurrentPasswordCorrect {\n\t\t\t\t\t\t\treturn apierrors.NewBadRequestError(apierrors.ErrorCodeCurrentPasswordMismatch, \"Current password required when setting new password.\")\n\t\t\t\t\t\t}\n\t\t\t\t\t\tsparkPasswordReauthenticated = true\n"
  ],
  [
    "\t\t\tvar sessionID *uuid.UUID\n\t\t\tif session != nil {\n\t\t\t\tsessionID = &session.ID\n\t\t\t}\n\n\t\t\tif terr = user.UpdatePassword(tx, sessionID); terr != nil {",
    "\t\t\tvar sessionID *uuid.UUID\n\t\t\tif session != nil {\n\t\t\t\tif sparkPasswordReauthenticated {\n\t\t\t\t\t// Validate the same native authentication context under lock.\n\t\t\t\t\t// A parallel logout or MFA generation change cannot commit a\n\t\t\t\t\t// password update from an already superseded session.\n\t\t\t\t\tlockedSession, lockErr := models.FindSessionByID(tx, session.ID, true)\n\t\t\t\t\tif lockErr != nil {\n\t\t\t\t\t\tif models.IsNotFoundError(lockErr) {\n\t\t\t\t\t\t\treturn apierrors.NewForbiddenError(apierrors.ErrorCodeBadJWT, \"Session token has been superseded\")\n\t\t\t\t\t\t}\n\t\t\t\t\t\treturn apierrors.NewInternalServerError(\"Error checking password reauthentication session\").WithInternalError(lockErr)\n\t\t\t\t\t}\n\t\t\t\t\tif lockedSession.UserID != user.ID || !sparkAuthenticationGenerationMatches(session.SparkAuthGeneration, lockedSession.SparkAuthGeneration) {\n\t\t\t\t\t\treturn apierrors.NewForbiddenError(apierrors.ErrorCodeBadJWT, \"Session token has been superseded\")\n\t\t\t\t\t}\n\t\t\t\t\t// nil invokes native Logout(tx,user.ID) instead of\n\t\t\t\t\t// LogoutAllExceptMe. Password and revocation commit together.\n\t\t\t\t} else {\n\t\t\t\t\tsessionID = &session.ID\n\t\t\t\t}\n\t\t\t}\n\n\t\t\tif terr = user.UpdatePassword(tx, sessionID); terr != nil {"
  ]
]

def patch_user_update(source):
    for old,new in PATCHES:
        if source.count(old)!=1:
            raise ValueError("Reviewed native password reauthentication anchor missing, ambiguous or patched")
        source=source.replace(old,new,1)
    return source

def main():
    src=Path(sys.argv[1]).resolve()
    if subprocess.check_output(["git","-C",str(src),"rev-parse","HEAD"],text=True).strip()!=PIN:
        raise SystemExit("Incorrect upstream source")
    if not (src/"internal/api/spark_auth_generation.go").is_file() or not (src/"internal/api/spark_sms_mfa_exchange.go").is_file():
        raise SystemExit("Native generation and SMS candidate required first")
    path=src/"internal/api/user.go"
    path.write_text(patch_user_update(path.read_text(encoding="utf-8")),encoding="utf-8")
    print("Prepared exact pinned password reauthentication CANDIDATE; native tests required")

if __name__=="__main__":main()
