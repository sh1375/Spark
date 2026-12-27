'use strict';
(function () {
  // No initData, startParam, contact, token, identity or other user data is read
  // or forwarded to Spark. The user authenticates independently in Spark.
  const link = document.getElementById('open-spark');
  const status = document.getElementById('status');
  const expand = document.getElementById('expand-miniapp');
  const close = document.getElementById('close-miniapp');
  const app = window.Bale?.WebApp;
  const invoke = (name, ...args) => {
    try { if (typeof app?.[name] === 'function') { app[name](...args); return true; } } catch {}
    return false;
  };
  if (app?.colorScheme === 'dark' || app?.colorScheme === 'light') {
    document.documentElement.dataset.theme = app.colorScheme;
  }
  let destination;
  try {
    const url = new URL(document.querySelector('meta[name="spark-launch-url"]').content);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
      || url.origin === location.origin || url.hostname.endsWith('.invalid')) throw new Error();
    destination = url.href;
    link.href = destination;
    link.hidden = false;
  } catch {
    status.textContent = 'آدرس مقصد اسپارک هنوز توسط مدیر تنظیم نشده است.';
    invoke('ready');
    return;
  }
  if (app?.isMiniAppSupported === true) {
    status.textContent = 'مینی‌اپ آماده است؛ ورود مستقل از حساب بله انجام می‌شود.';
    expand.hidden = typeof app.expand !== 'function';
    close.hidden = typeof app.close !== 'function';
    expand.addEventListener('click', () => invoke('expand'));
    close.addEventListener('click', () => invoke('close'));
    link.addEventListener('click', event => {
      // If the SDK cannot open an external browser, allow the normal anchor.
      if (invoke('openLink', destination, {try_instant_view:false})) event.preventDefault();
    });
  } else {
    status.textContent = 'نسخه بله از این مینی‌اپ پشتیبانی نمی‌کند یا صفحه در مرورگر عادی باز شده است. در صورت نیاز بله را به‌روز کنید.';
  }
  invoke('ready');
})();
