# کنترل پیوست پیام‌ها در Spark

دامنهٔ این تغییر چت خصوصی، گروه و کانال است. پیوست‌ها پس از مهاجرت خاموش و توقف اضطراری فعال است. مجوز آرشیو رمزدار برای تمام فرستندگان خالی است. متن و ماژول‌های مستقل به اسکنر وابسته نیستند.

## جریان داده

```mermaid
flowchart TD
  A[ChatInputBar / ChannelInputBar / ForwardModal] --> B[Authenticated Edge]
  B --> C[Policy, destination and quota lease]
  C --> D[Bounded private memory]
  D --> E[TLS gateway]
  E --> F[Offline worker and isolated parsers]
  F --> G[ClamAV]
  G --> H{Clean verdict and matching SHA-256}
  H -->|No| I[Reject and discard]
  H -->|Yes| J[Reserved receipt]
  J --> K[Private Storage admission trigger]
  K --> L[Pending object]
  L --> M[Message transaction and receipt link]
  L --> N[Cancellation and expired receipt cleanup]
  M --> O[Membership, RLS and current policy]
  O --> P[Authenticated download with integrity recheck]
```

قرنطینهٔ آواتار در avatar-upload و avatar-quarantine به تبدیل عکس، تأیید پروفایل و حذف نسخهٔ قبلی وابسته است. برای پیام‌ها از همان اصل جداسازی، مجوز کامل و پاک‌سازی استفاده شده است. قرنطینهٔ موقت فایل پیام در حافظه است. قطع اجرا پیش از ذخیره باعث از دست رفتن درخواست می‌شود. در این حالت باید دوباره ارسال کرد. فایل پیش از نتیجهٔ سالم وارد Storage نمی‌شود. نوشتن شیء و ثبت پیام یک تراکنش توزیع‌شده نیستند. شیء pending غیرقابل خواندن است و انتشار با تغییر وضعیت رسید در تراکنش پیام انجام می‌شود. پاک‌سازی روی ارسال‌های بعدی حداکثر سه رسید بیش از یک ساعت را بررسی می‌کند. در زمان توقف، صف را پایش کنید. هرگز اشیای attached را با حذف مستقیم SQL پاک نکنید.

## مسیرها

| ورودی | کنترل |
|---|---|
| ChatInputBar و ChannelInputBar | chatUpload و chatPolicy، سپس POST به chat-attachment-upload با شناسهٔ گفتگو یا کانال و شناسهٔ درخواست |
| فایل صوتی و ویدئو | رابط قدیمی باقی است، سیاست فعلی اجازهٔ انتشار نمی‌دهد |
| ForwardModal | دریافت مجاز مبدأ و اسکن دوباره با مسیر و رسید جدید برای مقصد |
| ChatMessageCore و ChannelMessageItem | POST با download=1، دسترسی پیام تحت RLS، بازبینی هش و سیاست، بدون لینک امضاشده |
| لغو ارسال | POST با cancel=1 و تطبیق مالک و وضعیت رسید |
| PortalConfigPage | بخش امنیت و مدیریت پیوست‌ها، POST با policy=1 و کنترل مدیر فعال در دیتابیس |
| عکس پروفایل | ProfilePage و UserProfileForm به avatar-upload، مستقل |
| عکس کانال | ChannelSettingsModal با attachments/channel-avatars و URL عمومی، مستقل و نیازمند بررسی جداگانه |
| صورت‌جلسه | minutesAttachments و minutes-attachment-upload با دانلود امضاشدهٔ جداگانه |
| وظایف | TasksPage و ActionCapabilitiesPanel با task-attachments و لینک‌های مستقل |
| سایر دارایی‌ها | PortalConfigPage و MinutesConfigPanel با سیاست‌های مجزا |

## محدودیت‌ها و تنظیمات

- بعد از بررسی اسکنر، مدیر فعال از پیکربندی، امنیت، بخش پیوست‌ها، گزینه‌های مقصد و نوع را ذخیره می‌کند و توقف را جداگانه برمی‌دارد. شرح عملیات به‌صورت خودکار ثبت می‌شود و نیازی به ورود دلیل نیست. ذخیرهٔ همزمان نسخهٔ قدیمی رد می‌شود. گزارش در spark_attachment_audit شامل نسخه‌های قبل و بعد، شرح عملیات، شناسه و زمان است.
- برای آرشیو رمزدار، آرشیوها و مقصد باید مجاز باشند. مدیر یک کاربر را در فهرست انتخاب می‌کند یا شناسهٔ دقیق را وارد می‌کند و مجوز همان فرستنده را می‌دهد یا لغو می‌کند. این مجوز به گیرنده ارث نمی‌رسد. ارسال مجدد نیاز به مجوز و رمز دوباره دارد. رمز در بدنهٔ محدود TLS است. ثبت بدنه، dump و ابزارهای ضبط درخواست را در تمام مسیرها غیرفعال کنید. رمز در رسید، لاگ و کوئری ثبت نمی‌شود. تضمینی برای پاک شدن فوری حافظهٔ مدیریت‌شده وجود ندارد.
- فقط لایهٔ بیرونی ZIP و در صورت پشتیبانی واقعی کتابخانه RAR و 7Z قابل بازکردن است. آرشیو رمزدار درونی، رمز غلط و الگوریتم ناشناخته رد می‌شوند. نسخهٔ موقت بازبسته‌بندی‌شده با نام‌های تولیدی و محتوای استخراج‌شده و سپس پوشش اصلی اسکن می‌شوند. فقط اصل بایت‌های فایل در Storage می‌ماند. سقف نسخهٔ موقت ۴۹ MiB است. رمز و طول آن از سقف درخواست ۵۰ MiB کسر می‌شوند. آرشیو عادی به مجوز ویژه نیاز ندارد.
- سقف بازشدن ۱۰۰ MiB، ۵۱۲ عضو، عمق ۳ و نسبت تجمعی ۱۰۰ برابر است. ZIP و بسته‌های Office پیش‌بررسی می‌شوند. اندازه و تعداد برخی جریان‌ها پیشاپیش قابل اعتماد نیست و در جریان خواندن محدود می‌شود. اجرای فایل، ماکرو و اجرای فایل اجرایی مجاز نیست. در آینده ارسال اجرایی فقط با مسیر مجزای تأیید نقش و ثبت ممیزی قابل بررسی است.
- سقف همزمان دو درخواست پذیرفته‌شده، یک درخواست برای هر کاربر، یک Worker سریالی، انتظار اتصال دو ثانیه، اعتبار رزرو ۱۲۰ ثانیه و دریافت ۳۰ ثانیه است. درخواست تکراری همان شناسه شیء دوم نمی‌سازد. تلاش بعد از خطای مبهم را بعد از بررسی پیام انجام دهید. پیش‌فرض کاربر ۱۰ درخواست در دقیقه و ۲۵۰ MiB در ۲۴ ساعت و IP برابر ۶۰ و ۱۰۲۴ است. تلاش پذیرفته‌شده حتی در صورت رد بعدی مصرف سهمیه دارد. کارگر حداکثر ۳ GiB، دو CPU، ۶۴ پردازش و ۱۲۸ MiB فضای tmpfs دارد. برای Edge و درگاه هم محدودیت حافظه، اتصال، تعداد درخواست و فضای دیسک متناسب با بار واقعی در میزبان و WAF تعیین و با بار واقعی آزمون شود. بارگذاری به قطعات محدود خوانده می‌شود و هر فایل کامل در حافظه قرار می‌گیرد.
- clamscan حفظ شده است. مقایسهٔ clamd نیازمند اندازه‌گیری حافظهٔ پایدار، زمان بارگذاری دیتابیس، تأخیر صدک ۹۵، منابع همزمان و ایزوله‌سازی تحت همان بار و همان CVD است. هیچ نتیجهٔ کارایی از پیش فرض نشده است.

## ترتیب استقرار و بازگشت

1. ابتدا در Test از تنظیمات، مسیرهای Edge، DB، Storage، Manager و نسخهٔ قبلی بسته پشتیبان تهیه کنید. مهاجرت‌های قبلی 20261223220000 و 20261223230000 را بررسی کنید. نصب تازه به اسکیمای پایهٔ واقعی Spark شامل پروفایل، گفتگو، عضویت و Storage نیاز دارد. مهاجرت تاریخی حذف‌شده را جعل نکنید.
2. همهٔ ورودی‌های عمومی، WAF، دامنهٔ API و مسیرهای جایگزین را شناسایی کنید. قبل از تغییر، تولید URL امضاشده و ارسال پیوست را موقتاً ببندید. در هر سرور عمومی attachment-cutover.conf را از deploy/document-scanner در سطح server اعمال کنید. دسترسی مستقیم به مبدأ، مسیرهای معادل، S3 و CDN را نیز ببندید. دسترسی سرویس داخلی Edge را حفظ کنید. نسخهٔ قبلی TTL معمول ۳۰۰ ثانیه داشت. تمام cacheها را تخلیه کنید، بیشترین TTL واقعی را همراه حاشیهٔ اختلاف ساعت صبر کنید و با لینک قدیمی و شکل‌های معادل مسیر آزمون منفی بگیرید. اگر مبدأ مستقیم قابل بستن نیست، تا ابطال واقعی یا انقضای همه لینک‌ها فعال نکنید. بایت‌های تحویل‌شده، تصویر در حافظهٔ مرورگر و دانلود در حال انتقال قابل پس گرفتن نیستند.
3. Nginx را اعتبارسنجی کنید. X-Spark-Client-IP باید در تمام ورودی‌ها بازنویسی شود. فقط بعد از بررسی پراکسی‌های مورد اعتماد، جلوگیری از دسترسی مستقیم و آزمون جعل، SPARK_TRUST_ATTACHMENT_IP=true را در محیط واقعی Edge اعمال کنید. بدون آن تمام کاربران یک سهمیهٔ IP مشترک محدود دارند. نرخ دانلود، فشار اتصال و سقف درخواست‌ها را نیز در WAF محدود کنید.
4. مهاجرت 20261224090000_attachment_controls.sql را یک‌بار به‌صورت تراکنشی اعمال کنید. نقش‌های Storage و مقدار auth.role در درخواست داخلی را در نسخهٔ واقعی کنترل کنید. اسناد قدیمی بدون رسید سالم قابل دانلود نیستند. با تأیید مالک برای هر شیء قدیمی، مسیر و عضویت مبدأ را بررسی و نسخهٔ جدید را از فرایند کامل اسکن و ثبت عبور دهید. هیچ نتیجهٔ سالم ساختگی یا دسترسی موقت عمومی ایجاد نکنید.
5. طبق deploy/document-scanner/README.md بستهٔ امضاشدهٔ v3 را با فهرست نوع‌ها شامل تصاویر بسازید. در Airgap همان بسته را با کلید مستقل وارد کنید. نسخهٔ قدیمی فاقد هش و مشخصات موتور قابل قبول نیست. پس از مهاجرت کنترل پیوست‌ها، 20261224120000_clamav_no_age_limit.sql را اعمال کنید. قدمت دیتابیس مانع اسکن نیست. امضا، نسخه و معتبر بودن زمان ساخت همچنان بررسی می‌شوند. آزمون واقعی EICAR و فایل سالم، دسترسی غیرمجاز، شبکهٔ قطع، عضویت لغوشده، تغییر سیاست زیر بار و پاسخ با no-store و attachment و nosniff قبل از فعال‌سازی الزامی است. پروتکل جدید Edge و Scanner را همراه UI مستقر کنید.
6. بازگشت با توقف اضطراری شروع می‌شود. محدودیت Storage، مسدودسازی لینک قدیمی، حسابرسی و داده‌ها را نگه دارید. فقط به بستهٔ v3 سالم و سازگار بازگردید. در نبود آن، ارسال و دانلود را بسته بگذارید و پیام متنی را بررسی کنید. بازگشت به کلاینتی که URL امضاشده می‌سازد راه‌حل ایمن نیست.

## بازتولید آزمایش‌ها

از ریشهٔ مخزن و در محیط آزمایشی جداگانه اجرا کنید. پیش‌نیازهای Python در راهنمای اسکنر آمده است. آزمون SQL از @electric-sql/pglite و اسکیمای مصنوعی استفاده می‌کند. برای ZIP رمزدار ابزار zip لازم است. نمونهٔ مرورگر با Vite روی 5144 و Playwright از انتقال شبیه‌سازی‌شده استفاده می‌کند.

```bash
node --import tsx --test tests/chat/*.test.{ts,mjs} tests/audit/universalRuntime.test.mjs
node tests/chat/attachment_controls.mjs
PYTHONPATH=deploy/document-scanner python tests/chat/document_parser.py
python tests/chat/encrypted_archive.py
python tests/chat/scanner_sandbox.py
python tests/chat/scanner_manager.py
python tests/chat/storageProxy.test.py
python tests/chat/document_browser.py
```

## Attachment readiness and coordinated rollout

Apply only pending migrations in version order. The new
`20261224160000_attachment_readiness.sql` expects the existing attachment
controls, the no-age-limit migration and the canonical profile columns
`is_security_admin`, `is_active`, `account_status`. Verify
`is_current_security_admin()` under the caller JWT. Run the new SQL and
migration-history write in one transaction (Manager wraps the SQL). PostgreSQL
delivers the schema notification on commit. Do not replay older migrations.
Use a database backup and a disposable test copy first.

Update Manager and verify all four RPCs via the local API gateway before
activating Edge and the browser build. The Manager sends null actors and
expects specific denials without creating uploads. A failure after commit
requires checking PostgREST connectivity, grants and cache, then rerunning
validation, never repeating the committed migration. Full validation sends
a fresh reload notification. Online and offline application updates do not
apply SQL. For offline updates include the matching Edge supplement.

Build a new signed scanner release with both Gateway and Worker. Test the
unchanged real health scan and the private TLS /availability probe. This
probe checks a live worker that completed startup acceptance and returns
the signed release extension list. It cannot issue a clean verdict. Busy or
unreachable scanners can temporarily disable the picker. After a scan failure
a successful real scan (including health) is required to recover. Old images
without this endpoint leave the new picker disabled. Stage the scanner before
Edge, then the frontend. Policy changes take effect in the database on commit.
Visible clients refresh every 15 seconds, on focus and before sending bytes.
No automatic change is made to enabled, stopped, grants or existing files.
The security administrator must deliberately enable sending and clear the stop
when appropriate. The service records the action automatically.

For rollback stop attachments first, restore the previous matching UI, Edge
and scanner release, and retain the hardened database checks and audit rows.
Do not restore the old general-admin admission rule. Test in isolation with
`tests/chat/attachment_postgrest.py` (non-root, initdb, postgres, postgrest,
psycopg and PyJWT), `tests/chat/attachment_browser.mjs` (playwright-core,
CHROMIUM executable path) and `tests/chat/scanner_docker.sh`.


## Edge Runtime worker trust configuration

Supabase Edge Runtime user workers use a virtual filesystem, so reading the
running host's `main/scanner.json` from `localDocumentScan.ts` fails even if the
file is mounted in the container. Both availability and scanning read
`SPARK_SCANNER_HOST` and `SPARK_SCANNER_CA_B64` from the worker environment.
Only the public CA is carried through the root-owned env file.

After installing/updating/rolling back a signed scanner release, run
`sudo python3 deploy/document-scanner/sync_edge_env.py` from the deployed
Spark repository. Back up the env file before synchronizing. Recreate only the
existing Edge Functions service using its normal Compose configuration
(`--no-deps --force-recreate functions`), then run `spark --scanner health`
to reattach the new Edge container to the private scanner network and verify
the real scanner. This step is also required after certificate rotation.
Missing, malformed or stale trust configuration fails closed; never disable
TLS verification, invent clean receipts or expose the scanner port.
The helper intentionally does not restart containers or alter attachment policy.


## دلایل رد فایل (بدون افشای جزئیات فنی)

Scanner جدید پاسخ محدود و ساخت‌یافتهٔ `422` با یکی از کدهای
`FORMAT` (اعتبار ساختار/نوع یا سیاست parser)، `MALWARE` (هشدار واقعی
ClamAV درباره محتوای آلوده یا مشکوک)، `SCAN_LIMIT` (محدودیت اسکن)،
`ARCHIVE_CONTENT` (آرشیو با رمز یا محتوای غیرقابل‌بررسی)،
`ENCRYPTED_CONTENT` (هشدار محتوای رمزگذاری‌شده) یا `CONTENT`
(رد بدون دلیل دقیق) برمی‌گرداند. Edge فقط همین کدها را می‌پذیرد و
کلاینت پیام فارسی متناسب نشان می‌دهد. خطای نوع/ساختار HTTP 415،
رد آنتی‌ویروس و آرشیو HTTP 422 و خرابی واقعی سرویس HTTP 503 است.
نام امضای بدافزار، محتوای فایل، رمز، نام فایل و stack trace بازگردانده
نمی‌شوند. هشدار آنتی‌ویروس لزوماً اثبات قطعی آلودگی نیست.
نسخه‌های قدیمی Scanner که فقط 422 خالی می‌دهند با پیام خنثی CONTENT
سازگارند؛ نباید به دروغ برچسب بدافزار بخورند. این تغییر هیچ فرمت
جدیدی را مجاز نمی‌کند. برای پیام دقیق آنتی‌ویروس، Image جدید امضاشده،
Edge و frontend را هماهنگ مستقر کنید و پس از چرخش CA،
`sync_edge_env.py` و اتصال مجدد Edge را اجرا کنید.
