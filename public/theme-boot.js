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
  var slowTimer = null;

  function syncBootMark() {
    var mark = document.getElementById('app-boot-mark');
    if (mark) {
      mark.setAttribute('src', '/brand/ledger-knot/mark-' + asset + '.png');
    }
  }

  function showBootFailure() {
    if (dismissed) return;
    if (slowTimer !== null) {
      clearTimeout(slowTimer);
      slowTimer = null;
    }
    var bootEl = document.getElementById('app-boot');
    if (bootEl) {
      bootEl.setAttribute('data-boot-state', 'failed');
      bootEl.setAttribute('role', 'alert');
      bootEl.setAttribute('aria-label', '应用未能启动');
    }
  }

  function wireBootControls() {
    syncBootMark();
    var reloadBtn = document.getElementById('app-boot-reload');
    if (reloadBtn && !reloadBtn.__monexusWired) {
      reloadBtn.__monexusWired = true;
      reloadBtn.addEventListener('click', function () {
        window.location.reload();
      });
    }
  }

  // Capture-phase listener catches <script id="app-entry-script"> load errors
  // even if the network failure settles before DOMContentLoaded fires.
  function onEntryScriptError(ev) {
    if (dismissed) return;
    var target = ev && ev.target;
    if (target && target.id === 'app-entry-script') {
      showBootFailure();
    }
  }
  window.addEventListener('error', onEntryScriptError, true);

  slowTimer = setTimeout(function () {
    if (dismissed) return;
    var bootEl = document.getElementById('app-boot');
    if (bootEl && bootEl.getAttribute('data-boot-state') !== 'failed') {
      bootEl.setAttribute('data-boot-state', 'slow');
      var textEl = document.getElementById('app-boot-text');
      if (textEl) textEl.textContent = '加载时间较长，请稍候…';
    }
  }, 12000);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wireBootControls, { once: true });
  } else {
    wireBootControls();
  }

  window.__monexusBoot = {
    dismiss: function () {
      if (dismissed) return;
      dismissed = true;
      window.removeEventListener('error', onEntryScriptError, true);
      if (slowTimer !== null) {
        clearTimeout(slowTimer);
        slowTimer = null;
      }
    },
    markFailed: showBootFailure,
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
