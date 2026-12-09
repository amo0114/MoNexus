// Theme boot: apply the stored theme before first paint to avoid FOUC.
// Kept as a classic blocking script (not inline) so the CSP needs no
// 'unsafe-inline' for scripts.
// A visitor without an explicit choice starts in the product-default
// ink theme. Legacy 'default' remains an explicit light choice.
// ink 主题使用 black 系列品牌素材（favicon-black-* / mark-black）。
(function () {
  var variant = 'ink';
  var asset = 'black';

  function applyThemeBoot(targetVariant) {
    variant = targetVariant;
    if (variant === 'soft' || variant === 'ink') {
      document.documentElement.setAttribute('data-theme', variant);
      document.documentElement.classList.remove('dark');
    } else if (variant === 'dark') {
      document.documentElement.removeAttribute('data-theme');
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.removeAttribute('data-theme');
      document.documentElement.classList.remove('dark');
    }

    asset = variant === 'ink' ? 'black' : variant;

    var ico = document.getElementById('brand-favicon-ico');
    if (ico) {
      ico.setAttribute('href', '/brand/ledger-knot/favicon-' + asset + '.ico');
    }

    var icons = document.querySelectorAll('link[data-brand-favicon-size]');
    for (var i = 0; i < icons.length; i++) {
      var size = icons[i].getAttribute('data-brand-favicon-size');
      if (size) {
        icons[i].setAttribute('href', '/brand/ledger-knot/favicon-' + asset + '-' + size + '.png');
      }
    }

    var appleTouchIcon = document.getElementById('brand-apple-touch-icon');
    if (appleTouchIcon) {
      appleTouchIcon.setAttribute('href', '/brand/ledger-knot/favicon-' + asset + '-180.png');
    }

    var themeColor = document.getElementById('brand-theme-color');
    if (themeColor) {
      themeColor.setAttribute(
        'content',
        variant === 'dark' ? '#0A0A14' : variant === 'soft' ? '#FFF8EC' : variant === 'ink' ? '#EEF0EE' : '#F8FAFC'
      );
    }
  }

  try {
    var t = localStorage.getItem('theme');
    if (t === 'soft' || t === 'ink' || t === 'dark') {
      applyThemeBoot(t);
    } else if (t === 'light' || t === 'default') {
      applyThemeBoot('light');
    } else {
      applyThemeBoot('ink');
    }
  } catch (e) {
    // Storage unavailable (private mode / blocked): deterministically apply ink default.
    try {
      applyThemeBoot('ink');
    } catch (ignored) {}
  }

  // Boot watchdog stays outside storage try/catch so entry failures still recover
  // even when localStorage is blocked.
  var dismissed = false;
  var failed = false;
  var slowTimer = null;
  var appCssWaiters = [];

  function isSameOriginHref(href) {
    if (!href) return true;
    try {
      return new URL(href, window.location.href).origin === window.location.origin;
    } catch (e) {
      return true;
    }
  }

  function hasPopulatedSheet(link) {
    var sheet = link && link.sheet;
    if (!sheet) return false;
    try {
      if (sheet.cssRules && sheet.cssRules.length === 0) return false;
      return true;
    } catch (e) {
      return !isSameOriginHref(link.href || '');
    }
  }

  function findPendingAppCssLinks() {
    var links = document.querySelectorAll('link[data-monexus-app-css]');
    var pending = [];
    for (var i = 0; i < links.length; i++) {
      var link = links[i];
      if (link.media === 'all') continue;
      if (hasPopulatedSheet(link)) {
        link.media = 'all';
        continue;
      }
      pending.push(link);
    }
    return pending;
  }

  function flushAppCssWaiters() {
    if (findPendingAppCssLinks().length > 0) return;
    var callbacks = appCssWaiters.splice(0, appCssWaiters.length);
    for (var i = 0; i < callbacks.length; i++) {
      try {
        callbacks[i]();
      } catch (e) {}
    }
  }

  function onAppCssLoad(ev) {
    var target = ev && ev.target;
    if (target && target.tagName === 'LINK' && target.hasAttribute && target.hasAttribute('data-monexus-app-css')) {
      target.media = 'all';
      flushAppCssWaiters();
    }
  }

  function applyBootFailureState() {
    if (dismissed || !failed) return;
    var bootEl = document.getElementById('app-boot');
    if (bootEl) {
      bootEl.setAttribute('data-boot-state', 'failed');
      bootEl.setAttribute('role', 'alert');
      bootEl.setAttribute('aria-label', '应用未能启动');
    }
  }

  function showBootFailure() {
    if (dismissed) return;
    failed = true;
    if (slowTimer !== null) {
      clearTimeout(slowTimer);
      slowTimer = null;
    }
    applyBootFailureState();
  }

  // Delegate reload clicks at document level so the button works immediately even
  // if DOMContentLoaded has not fired yet (e.g. blocked module load).
  function onDocumentClick(ev) {
    var target = ev && ev.target;
    if (!target || typeof target.closest !== 'function') return;
    if (target.closest('#app-boot-reload')) {
      window.location.reload();
    }
  }
  document.addEventListener('click', onDocumentClick);

  function isSameOriginModuleAsset(url) {
    if (!url || typeof url !== 'string') return false;
    try {
      var parsed = new URL(url, window.location.origin);
      if (parsed.origin !== window.location.origin) return false;
      return parsed.pathname.indexOf('/assets/') === 0 || parsed.pathname.indexOf('/src/') === 0;
    } catch (e) {
      return false;
    }
  }

  // Capture-phase error listener covers:
  // 1) Vite dev/prod module <script type="module"> load 404 / static dep 404
  //    (Vite rewrites the entry <script> tag and drops custom ids in prod builds).
  // 2) Main app stylesheet <link data-monexus-app-css> load 404.
  // 3) Top-level entry module evaluation exceptions dispatched to window before React mounts.
  function onPreBootError(ev) {
    if (dismissed) return;
    var target = ev && ev.target;
    if (target && target !== window && target.tagName === 'LINK') {
      if (target.hasAttribute && target.hasAttribute('data-monexus-app-css')) {
        showBootFailure();
      }
      return;
    }
    if (target && target !== window && target.tagName === 'SCRIPT') {
      var scriptType = (target.getAttribute && target.getAttribute('type')) || target.type || '';
      var scriptSrc = (target.getAttribute && target.getAttribute('src')) || target.src || '';
      if (scriptType === 'module' || target.id === 'app-entry-script' || isSameOriginModuleAsset(scriptSrc)) {
        showBootFailure();
      }
      return;
    }
    if (ev && (ev.error || ev.message)) {
      if (!ev.filename || isSameOriginModuleAsset(ev.filename)) {
        showBootFailure();
      }
    }
  }

  function onPreBootRejection() {
    if (dismissed) return;
    showBootFailure();
  }

  // Per HTML spec, resource `load` events on <link>/<script> propagate through
  // `document` in capture phase (skipping `window`), so listen on `document`.
  document.addEventListener('load', onAppCssLoad, true);
  document.addEventListener('error', onPreBootError, true);
  window.addEventListener('error', onPreBootError, true);
  window.addEventListener('unhandledrejection', onPreBootRejection);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      applyBootFailureState();
      flushAppCssWaiters();
    }, { once: true });
  } else {
    flushAppCssWaiters();
  }

  slowTimer = setTimeout(function () {
    if (dismissed || failed) return;
    var bootEl = document.getElementById('app-boot');
    if (bootEl && bootEl.getAttribute('data-boot-state') !== 'failed') {
      bootEl.setAttribute('data-boot-state', 'slow');
      var textEl = document.getElementById('app-boot-text');
      if (textEl) textEl.textContent = '加载时间较长，请稍候…';
    }
  }, 12000);

  window.__monexusBoot = {
    dismiss: function () {
      if (dismissed) return;
      dismissed = true;
      document.removeEventListener('load', onAppCssLoad, true);
      document.removeEventListener('error', onPreBootError, true);
      window.removeEventListener('error', onPreBootError, true);
      window.removeEventListener('unhandledrejection', onPreBootRejection);
      document.removeEventListener('click', onDocumentClick);
      if (slowTimer !== null) {
        clearTimeout(slowTimer);
        slowTimer = null;
      }
    },
    markFailed: showBootFailure,
    whenAppCssReady: function () {
      if (failed) {
        return new Promise(function () {});
      }
      if (findPendingAppCssLinks().length === 0) {
        return Promise.resolve();
      }
      return new Promise(function (resolve) {
        appCssWaiters.push(resolve);
      });
    },
  };

  // Web fonts are progressive enhancement: links injected by script do not
  // block first paint, so an unreachable font CDN can only delay the swap,
  // never the page. Nunito is only needed by the soft theme. Keep the URLs in
  // sync with THEME_FONT_HREF in src/lib/ThemeProvider.tsx.
  function loadFont(id, href) {
    if (document.getElementById(id)) return;
    var link = document.createElement('link');
    link.id = id;
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  }
  try {
    loadFont('font-base', 'https://fonts.googleapis.com/css2?family=Exo+2:wght@400;500;600;700&family=Orbitron:wght@600;700&display=swap');
    if (document.documentElement.getAttribute('data-theme') === 'soft') {
      loadFont('font-soft', 'https://fonts.googleapis.com/css2?family=Nunito:wght@400;500;600;700;800&display=swap');
    }
  } catch (e) {}
})();
