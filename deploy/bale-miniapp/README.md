# Bale MiniApp launcher (separate public origin)

The files in this directory are a standalone, public and cookie-less launcher, **not an
authenticated Spark route**. They never read or forward Bale identity, contact, initData,
startParam, or Spark session data. Do not copy the SDK into Spark's application bundle.
Do not place this launcher on an origin sharing Spark's authentication cookies.

Operator setup:
1. Host the three static files on a dedicated HTTPS origin (prefer a separate domain;
   a subdomain is suitable only when Spark/Auth cookies cannot reach it). Replace
   the placeholder `spark-launch-url` in index.html with the verified public Spark URL.
2. On that origin only, configure CSP and HTTPS as shown below. The Spark and Auth
   sites must retain their existing frame restrictions. Do not expose an API, login
   form, or user content on the launcher.
3. In Spark configuration → notifications → social networks → Bale MiniApp,
   enter the public target URL, public bot username, button text and optional
   registered short name. Save and preview. In Bale's BotFather, register the
   corresponding main, menu or direct miniapp URL. Test explicitly inside Bale.
4. The launcher's link opens the ordinary Spark site. Normal Spark sign-in and MFA are
   still required; Bale SDK callbacks are not authentication.

Example response policy for the **standalone launcher host only**:
```
Content-Security-Policy: default-src 'none'; script-src 'self' https://tapi.bale.ai; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors https://*.bale.ai; object-src 'none'
Referrer-Policy: no-referrer
X-Content-Type-Options: nosniff
Permissions-Policy: camera=(), microphone=(), geolocation=()
Cache-Control: no-store
```

Bale web uses an iframe; do not emit X-Frame-Options on this dedicated static origin.
Use a valid TLS certificate and HSTS. Verify actual headers and test the Android and
web clients. No developer token or external account is needed for local preview;
real BotFather registration and client opening are not simulated as a successful test.
Airgap: if the official SDK is unreachable, the launcher has a plain link fallback
when the public destination is reachable. Bale itself is an external service.

References: https://docs.bale.ai/miniapp and https://docs.bale.ai/links
