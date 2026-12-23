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
      appleTouchIcon.setAttribute('href', '/assets/pwa/v1/touch-' + asset + '-180.png');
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
  var fatalBlocked = false;
  var failureReason = 'entry';
  var slowTimer = null;
  var appCssWaiters = [];

  var FAILURE_MESSAGES = {
    entry: '入口脚本加载失败，可能是网络波动或站点刚完成更新。',
    css: '页面样式加载失败，可能是网络波动或站点刚完成更新。',
    init: '应用初始化异常，请刷新页面重试。',
  };

  function normalizeFailureReason(reason) {
    if (reason === 'css' || reason === 'init' || reason === 'entry') return reason;
    return 'entry';
  }

  function parseSameOriginUrl(url) {
    if (!url || typeof url !== 'string') return null;
    try {
      var parsed = new URL(url, window.location.href);
      if (parsed.origin !== window.location.origin) return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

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

  function applyBootFailureState() {
    if (dismissed || !failed) return;
    var bootEl = document.getElementById('app-boot');
    if (!bootEl) return;
    var errEl = document.getElementById('app-boot-error');
    var descEl = document.getElementById('app-boot-error-desc');
    var expectedDesc = FAILURE_MESSAGES[failureReason] || FAILURE_MESSAGES.entry;
    var alreadyApplied =
      bootEl.getAttribute('data-boot-state') === 'failed'
      && bootEl.getAttribute('data-boot-failure-kind') === failureReason
      && bootEl.getAttribute('role') === 'alert'
      && bootEl.getAttribute('aria-label') === '应用未能启动'
      && (!errEl || !errEl.hasAttribute('hidden'))
      && (!descEl || descEl.textContent === expectedDesc);
    if (alreadyApplied) return;
    bootEl.setAttribute('data-boot-state', 'failed');
    bootEl.setAttribute('data-boot-failure-kind', failureReason);
    bootEl.setAttribute('role', 'alert');
    bootEl.setAttribute('aria-label', '应用未能启动');
    if (errEl) {
      errEl.removeAttribute('hidden');
    }
    if (descEl) {
      descEl.textContent = expectedDesc;
    }
  }

  function showBootFailure(reason, isFatalResource) {
    if (dismissed) return;
    var nextReason = normalizeFailureReason(reason);
    if (isFatalResource) {
      fatalBlocked = true;
      appCssWaiters.length = 0;
    }
    if (!failed || (isFatalResource && failureReason === 'init')) {
      failureReason = nextReason;
    }
    failed = true;
    if (slowTimer !== null) {
      clearTimeout(slowTimer);
      slowTimer = null;
    }
    applyBootFailureState();
  }

  function flushAppCssWaiters() {
    if (dismissed || fatalBlocked) return;
    if (findPendingAppCssLinks().length > 0) return;
    var callbacks = appCssWaiters.splice(0, appCssWaiters.length);
    for (var i = 0; i < callbacks.length; i++) {
      try {
        callbacks[i]();
      } catch (e) {}
    }
  }

  function onAppCssLoad(ev) {
    if (dismissed) return;
    var target = ev && ev.target;
    if (!target || target.tagName !== 'LINK' || !target.hasAttribute || !target.hasAttribute('data-monexus-app-css')) {
      return;
    }
    if (target.sheet && !hasPopulatedSheet(target)) {
      showBootFailure('css', true);
      return;
    }
    target.media = 'all';
    flushAppCssWaiters();
  }

  function onWindowLoad() {
    if (dismissed || fatalBlocked) return;
    var links = document.querySelectorAll('link[data-monexus-app-css]');
    for (var i = 0; i < links.length; i++) {
      var link = links[i];
      if (link.media === 'all') continue;
      if (hasPopulatedSheet(link)) {
        link.media = 'all';
      } else {
        showBootFailure('css', true);
        return;
      }
    }
    flushAppCssWaiters();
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

  function isOwnedMarkedEntryScript(el) {
    if (!el || el === window || el.tagName !== 'SCRIPT') return false;
    if (!el.hasAttribute || !el.hasAttribute('data-monexus-entry')) return false;
    var rawSrc = el.getAttribute('src') || el.src || '';
    var parsed = parseSameOriginUrl(rawSrc);
    if (!parsed) return false;
    var scriptType = (el.getAttribute('type') || el.type || '').toLowerCase();
    if (scriptType !== 'module') return false;
    return parsed.pathname.indexOf('/assets/') === 0 || parsed.pathname === '/src/main.tsx';
  }

  function hasOwnedMarkedEntryScript() {
    var marked = document.querySelectorAll('script[data-monexus-entry]');
    for (var i = 0; i < marked.length; i++) {
      if (isOwnedMarkedEntryScript(marked[i])) return true;
    }
    return false;
  }

  function isOwnedEntryScript(target) {
    if (!target || target === window || target.tagName !== 'SCRIPT') return false;
    if (isOwnedMarkedEntryScript(target)) return true;
    // When the document already has an explicitly marked same-origin entry
    // script, never fall back to heuristic matching for other module scripts.
    if (hasOwnedMarkedEntryScript()) {
      return false;
    }
    var rawSrc = (target.getAttribute && target.getAttribute('src')) || target.src || '';
    var parsed = parseSameOriginUrl(rawSrc);
    if (!parsed) return false;
    var scriptType = ((target.getAttribute && target.getAttribute('type')) || target.type || '').toLowerCase();
    if (scriptType !== 'module') return false;
    // Backward compatibility with cached older production HTML (before
    // data-monexus-entry existed) and dev HTML without the marker attribute.
    return parsed.pathname === '/src/main.tsx' || /^\/assets\/index-[A-Za-z0-9_-]+\.js$/.test(parsed.pathname);
  }

  function getOwnedMarkedEntryScripts() {
    var marked = document.querySelectorAll('script[data-monexus-entry]');
    var owned = [];
    for (var i = 0; i < marked.length; i++) {
      if (isOwnedMarkedEntryScript(marked[i])) owned.push(marked[i]);
    }
    return owned;
  }

  function isOwnedBootRuntimeUrl(filename) {
    var parsed = parseSameOriginUrl(filename);
    if (!parsed) return false;
    var pathname = parsed.pathname;
    if (pathname === '/theme-boot.js' || /^\/assets\/theme-boot-[A-Za-z0-9_-]+\.js$/.test(pathname)) {
      return false;
    }
    var ownedEntries = getOwnedMarkedEntryScripts();
    if (ownedEntries.length > 0) {
      for (var i = 0; i < ownedEntries.length; i++) {
        var entryEl = ownedEntries[i];
        var entryParsed = parseSameOriginUrl(entryEl.getAttribute('src') || entryEl.src || '');
        if (!entryParsed) continue;
        if (entryParsed.pathname === pathname) return true;
        // In Vite dev mode (/src/main.tsx), static imports resolve directly under /src/.
        if (entryParsed.pathname === '/src/main.tsx' && pathname.indexOf('/src/') === 0) return true;
        var depsAttr = entryEl.getAttribute('data-monexus-boot-deps') || '';
        if (depsAttr) {
          var deps = depsAttr.split(',');
          for (var j = 0; j < deps.length; j++) {
            var depParsed = parseSameOriginUrl(deps[j].trim());
            if (depParsed && depParsed.pathname === pathname) return true;
          }
        }
      }
      return false;
    }
    // Backward compatibility when running against cached older HTML without data-monexus-entry.
    return pathname === '/src/main.tsx'
      || pathname.indexOf('/src/') === 0
      || /^\/assets\/index-[A-Za-z0-9_-]+\.js$/.test(pathname);
  }

  // Capture-phase resource error listener on `document` handles ONLY:
  // 1) MoNexus's own entry <script type="module" data-monexus-entry> (including
  //    static dependency 404s that propagate to the entry script element).
  // 2) MoNexus's main app stylesheet <link data-monexus-app-css>.
  // Third-party injected module scripts (e.g. Cloudflare beacon blocked by CSP)
  // and optional non-entry assets are strictly ignored.
  function onResourceError(ev) {
    if (dismissed) return;
    var target = ev && ev.target;
    if (!target || target === window || target === document) return;
    if (target.tagName === 'LINK') {
      if (target.hasAttribute && target.hasAttribute('data-monexus-app-css')) {
        showBootFailure('css', true);
      }
      return;
    }
    if (target.tagName === 'SCRIPT') {
      if (isOwnedEntryScript(target)) {
        showBootFailure('entry', true);
      }
    }
  }

  // Bubble-phase runtime ErrorEvent listener on `window` handles top-level
  // evaluation exceptions from MoNexus's own bundle before React mounts.
  // Empty-filename ErrorEvents (cross-origin "Script error.", ResizeObserver,
  // browser extensions) are ignored; async boot failures are caught explicitly
  // on the main.tsx bootstrap promise chain instead of blanket unhandledrejection.
  function onRuntimeError(ev) {
    if (dismissed || !ev) return;
    if (!(ev.error || ev.message)) return;
    if (!ev.filename || !isOwnedBootRuntimeUrl(ev.filename)) return;
    showBootFailure('init', false);
  }

  // Per HTML spec, resource `load`/`error` events on <link>/<script> do not
  // bubble; listening in capture phase on `document` catches each resource
  // event exactly once, while `window` bubble handles runtime ErrorEvents.
  document.addEventListener('load', onAppCssLoad, true);
  document.addEventListener('error', onResourceError, true);
  window.addEventListener('error', onRuntimeError);
  window.addEventListener('load', onWindowLoad);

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
    version: 2,
    dismiss: function () {
      if (dismissed) return;
      dismissed = true;
      appCssWaiters.length = 0;
      document.removeEventListener('load', onAppCssLoad, true);
      document.removeEventListener('error', onResourceError, true);
      window.removeEventListener('error', onRuntimeError);
      window.removeEventListener('load', onWindowLoad);
      document.removeEventListener('click', onDocumentClick);
      if (slowTimer !== null) {
        clearTimeout(slowTimer);
        slowTimer = null;
      }
    },
    markFailed: function (reason) {
      var normalized = normalizeFailureReason(reason);
      showBootFailure(normalized, normalized === 'entry' || normalized === 'css');
    },
    whenAppCssReady: function () {
      if (fatalBlocked) {
        return new Promise(function () {});
      }
      var pending = findPendingAppCssLinks();
      if (pending.length === 0) {
        return Promise.resolve();
      }
      for (var i = 0; i < pending.length; i++) {
        var link = pending[i];
        if (
          (link.sheet && !hasPopulatedSheet(link))
          || document.readyState === 'complete'
        ) {
          showBootFailure('css', true);
          return new Promise(function () {});
        }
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
