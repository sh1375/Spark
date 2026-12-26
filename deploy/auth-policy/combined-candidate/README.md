# Combined candidate (not deploy-ready)

This isolated branch retains both independently reviewed candidate commits and fixtures. The build applies policy1 base -> native TOTP generation -> SMS exchange route -> password reauthentication -> native password code. The last patch includes the feature-on native grant allowlist (refresh only) and native OAuth-server gate. It verifies the upstream commit and refuses to overwrite a candidate tag, labels the resulting image with the clean Spark revision, and reports its immutable image ID. Use that exact ID for all runtime acceptance.

```bash
bash deploy/auth-policy/combined-candidate/build.sh
TEST_COMBINED_NATIVE_MFA=true bash deploy/auth-policy/native-code-candidate/run_probe.sh IMAGE_ID postgres:17 python:3.13-slim
node --test tests/auth/nativePasswordCodeIntegration.test.mjs
```

The optional combined probe joins actual native password-code login to TOTP generation rotation and old access/refresh rejection. The existing native code negative/replay checks still run first. Other MFA candidate fixtures retain feature-off legacy login for isolated regression testing; separately run the SMS/canonical and password-reauth fixtures using the same combined image. Existing MFA release SQL and native code gateway migration remain staged. See both candidate readmes and run complete app-origin/Edge/REST/Storage/Realtime acceptance with feature on before considering cutover. No automatic production changes.
