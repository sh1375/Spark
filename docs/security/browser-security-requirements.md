# Browser security requirements

ASVS v5.0.0: V3.1.1 and V3.7.5.

Spark is intended for supported, up-to-date browsers on an organization-approved HTTPS origin (including isolated networks using a trusted organizational CA). Supported browsers must enforce HTTPS certificate validation, HSTS, CSP, MIME-type restrictions, referrer policy, frame restrictions, cross-origin opener isolation and the relevant cookie and origin policies. Login also requires a secure browser context, native Web Crypto random values and digest, TextEncoder and fetch.

If the secure context or required native APIs are absent, the application displays a Persian security notice instead of mounting the login or authenticated application routes. The public health view remains available for diagnostics. Development loopback is not a production security boundary.

Browser security headers are enforced by the browser and managed at the trusted web tier; a JavaScript capability check cannot establish that every browser implements every header. Administrators must use maintained browsers meeting the requirements above and must not approve legacy clients that lack them. Unsupported clients should upgrade rather than disable security policies.

Reference: https://cornucopia.owasp.org/taxonomy/asvs-5.0/03-web-frontend-security/01-web-frontend-security-documentation

Dynamic application APIs are not executable-resource endpoints. Their Edge router owns response context and transport framing, disallows JavaScript media types, prevents browser rendering as active content, and marks responses non-cacheable. The dedicated authentication origin also forwards bounded CSP reports to the privacy-filtered collector without forwarding session cookies or authorization.
