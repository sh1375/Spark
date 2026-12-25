# ASVS 3.5.3 explicit sensitive HTTP method boundary

Bale/Telegram deep-link token generation and daily-report dispatch accepted authenticated GET because the handlers only special-cased OPTIONS and did not require POST. The daily scheduler defaulted missing JSON to an empty object, allowing an authorized GET to enter the dispatch path. Phone-orphan repair and Bale send required a JSON body but lacked explicit method rejection.

All five now require POST before authorization, database initialization or dispatch. OPTIONS remains preflight only; other methods receive 405 with Allow: POST, OPTIONS, and no-store. Existing bearer/cron authentication and exact-origin CORS remain unchanged. Current app callers and systemd scheduler use POST. Run tests/audit/asvsSensitiveMethods.test.mjs and existing endpoint authorization/dispatch tests on the candidate. A live GET/HEAD probe may confirm rejection without sending any messages or issuing tokens.

This is a scoped remediation; it is not an exhaustive certification of all HTTP methods or CSRF controls.
