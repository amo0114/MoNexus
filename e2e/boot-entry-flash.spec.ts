import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type Page } from '@playwright/test'

const PROD_CSP =
  "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; worker-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self' https:"

const THEME_BOOT_JS = readFileSync(join(process.cwd(), 'public/theme-boot.js'), 'utf8')
const BOOT_LOADER_CSS = readFileSync(join(process.cwd(), 'public/boot-loader.css'), 'utf8')

interface BootRecorderState {
  installed: boolean
  bootObserved: boolean
  failedEvents: Array<{ target: string; attr: string; value: string | null }>
}

async function installBootMutationRecorder(page: Page) {
  await page.addInitScript(() => {
    const recorder: BootRecorderState = {
      installed: false,
      bootObserved: false,
      failedEvents: [],
    }
    ;(window as Window & { __bootRecorder?: BootRecorderState }).__bootRecorder = recorder

    const observeBoot = () => {
      const bootEl = document.getElementById('app-boot')
      if (!bootEl || (bootEl as HTMLElement & { __bootObserved?: boolean }).__bootObserved) return
      ;(bootEl as HTMLElement & { __bootObserved?: boolean }).__bootObserved = true
      recorder.bootObserved = true

      if (bootEl.getAttribute('data-boot-state') === 'failed') {
        recorder.failedEvents.push({ target: 'app-boot', attr: 'initial', value: 'failed' })
      }
      const errEl = document.getElementById('app-boot-error')
      if (errEl && !errEl.hasAttribute('hidden')) {
        recorder.failedEvents.push({ target: 'app-boot-error', attr: 'initial-hidden', value: null })
      }

      const attrObs = new MutationObserver((records) => {
        for (const rec of records) {
          const el = rec.target as HTMLElement
          if (el.id === 'app-boot' && rec.attributeName === 'data-boot-state' && el.getAttribute('data-boot-state') === 'failed') {
            recorder.failedEvents.push({ target: 'app-boot', attr: 'data-boot-state', value: 'failed' })
          }
          if (el.id === 'app-boot-error' && rec.attributeName === 'hidden' && !el.hasAttribute('hidden')) {
            recorder.failedEvents.push({ target: 'app-boot-error', attr: 'hidden', value: null })
          }
        }
      })
      attrObs.observe(bootEl, { attributes: true, attributeFilter: ['data-boot-state'] })
      if (errEl) {
        attrObs.observe(errEl, { attributes: true, attributeFilter: ['hidden'] })
      }
    }

    // Observe `document` (NOT `document.documentElement`, which is null at addInitScript time!).
    const rootObs = new MutationObserver(() => observeBoot())
    rootObs.observe(document, { childList: true, subtree: true })
    document.addEventListener('DOMContentLoaded', observeBoot)
    recorder.installed = true
  })
}

async function readBootRecorder(page: Page): Promise<BootRecorderState> {
  const recorder = await page.evaluate(
    () => (window as Window & { __bootRecorder?: BootRecorderState }).__bootRecorder,
  )
  expect(recorder, 'MutationObserver recorder must be initialized').toBeDefined()
  expect(recorder!.installed, 'MutationObserver recorder must install cleanly').toBe(true)
  expect(recorder!.bootObserved, '#app-boot element must have been observed').toBe(true)
  return recorder!
}

function buildProductionBootHarnessHtml(options: {
  injectThirdPartyBeforeEntry?: boolean
  injectThirdPartyAfterEntry?: boolean
  injectOptionalWidgetModule?: boolean
  themeBootSrc?: string
  bootLoaderHref?: string
  entrySrc?: string
  appCssHref?: string
}) {
  const beforeBeacon = options.injectThirdPartyBeforeEntry
    ? '<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js/before-entry" crossorigin="anonymous"></script>'
    : ''
  const afterBeacon = options.injectThirdPartyAfterEntry
    ? '<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js/after-entry" crossorigin="anonymous"></script>'
    : ''
  const optionalWidget = options.injectOptionalWidgetModule
    ? '<script type="module" src="/assets/optional-widget.js"></script>'
    : ''
  const themeBootSrc = options.themeBootSrc ?? '/theme-boot.js?v=e2e00001'
  const bootLoaderHref = options.bootLoaderHref ?? '/boot-loader.css?v=e2e00001'
  const entrySrc = options.entrySrc ?? '/assets/index-e2e.js'
  const appCssHref = options.appCssHref ?? '/assets/index-e2e.css'

  return `<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <title>MoNexus Boot Harness</title>
    <link rel="stylesheet" href="${bootLoaderHref}" />
    <script src="${themeBootSrc}"></script>
    ${beforeBeacon}
    <script type="module" crossorigin src="${entrySrc}" data-monexus-entry></script>
    ${optionalWidget}
    <link rel="stylesheet" media="print" data-monexus-app-css crossorigin href="${appCssHref}"><noscript><link rel="stylesheet" crossorigin href="${appCssHref}"></noscript>
  </head>
  <body>
    <div id="app-boot" role="status" aria-label="正在启动应用" data-boot-state="loading">
      <div class="boot-content">
        <div id="app-boot-mark" class="boot-mark" aria-hidden="true"></div>
        <div class="boot-spinner" aria-hidden="true"></div>
        <p id="app-boot-text" class="boot-text boot-loading-copy">正在加载 MoNexus…</p>
        <div id="app-boot-error" class="boot-error" hidden>
          <p id="app-boot-error-title" class="boot-error-title">应用未能启动</p>
          <p id="app-boot-error-desc" class="boot-text">入口脚本加载失败，可能是网络波动或站点刚完成更新。</p>
          <button id="app-boot-reload" type="button" class="boot-reload-btn">刷新页面</button>
        </div>
      </div>
    </div>
    <div id="root"></div>
    ${afterBeacon}
  </body>
</html>`
}

test.describe('Cold-start boot watchdog resilience under strict production CSP', () => {
  test('CSP-blocked third-party module scripts and crashing same-origin non-entry module cause zero failed flash and never deadlock whenAppCssReady', async ({ page }) => {
    const cspErrors: string[] = []
    page.on('console', (msg) => {
      if (msg.type() === 'error' && msg.text().includes('Content Security Policy')) {
        cspErrors.push(msg.text())
      }
    })

    await installBootMutationRecorder(page)

    await page.route('**/__boot-e2e-harness', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        headers: { 'Content-Security-Policy': PROD_CSP, 'Cache-Control': 'no-cache' },
        body: buildProductionBootHarnessHtml({
          injectThirdPartyBeforeEntry: true,
          injectThirdPartyAfterEntry: true,
          injectOptionalWidgetModule: true,
        }),
      })
    })
    await page.route('**/boot-loader.css*', async (route) => {
      await route.fulfill({ status: 200, contentType: 'text/css; charset=utf-8', body: BOOT_LOADER_CSS })
    })
    await page.route('**/theme-boot.js*', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: THEME_BOOT_JS })
    })
    await page.route('**/assets/optional-widget.js', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript; charset=utf-8',
        body: 'throw new Error("optional widget crashed");',
      })
    })
    await page.route('**/assets/index-e2e.css', async (route) => {
      // Simulate low-priority media="print" stylesheet arriving AFTER entry script, beacon CSP errors, & optional widget crash
      await new Promise((r) => setTimeout(r, 250))
      await route.fulfill({ status: 200, contentType: 'text/css; charset=utf-8', body: 'body { --app-ready: 1; }' })
    })
    await page.route('**/assets/index-e2e.js', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript; charset=utf-8',
        body: `
          window.__monexusBoot.whenAppCssReady().then(() => {
            const root = document.getElementById('root');
            root.innerHTML = '<main data-testid="boot-mounted-ok">Storefront Ready</main>';
            window.__monexusBoot.dismiss();
            document.getElementById('app-boot')?.remove();
          });
        `,
      })
    })

    await page.goto('/__boot-e2e-harness', { waitUntil: 'networkidle' })
    await expect(page.getByTestId('boot-mounted-ok')).toBeVisible()
    await expect(page.locator('#app-boot')).toHaveCount(0)

    // Verify CSP actually blocked both injected third-party module beacons
    expect(cspErrors.length).toBeGreaterThanOrEqual(2)
    // Verify MutationObserver ACTUALLY observed #app-boot and recorded ZERO failed flashes
    const recorder = await readBootRecorder(page)
    expect(recorder.failedEvents).toEqual([])
  })

  test('real homepage cold boot ignores CSP-blocked third-party module beacon with zero boot failure flash', async ({ page }) => {
    await installBootMutationRecorder(page)

    await page.route('**/', async (route) => {
      const req = route.request()
      if (req.resourceType() !== 'document') {
        await route.continue()
        return
      }
      const res = await route.fetch()
      const html = await res.text()
      const injected = html.replace(
        '</body>',
        '<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js/vce701823e78c4301a35b7e07294d87301792088814092" crossorigin="anonymous"></script></body>',
      )
      await route.fulfill({
        response: res,
        headers: {
          ...res.headers(),
          'content-security-policy': "script-src 'self' 'unsafe-inline' http://localhost:5173 http://127.0.0.1:5173",
        },
        body: injected,
      })
    })

    await page.goto('/', { waitUntil: 'networkidle' })
    await expect(page.locator('#app-boot')).toHaveCount(0)
    await expect(page.locator('#root')).not.toBeEmpty()

    const recorder = await readBootRecorder(page)
    expect(recorder.failedEvents).toEqual([])
  })

  test('positive control & release-switch survival: old HTML ?v= boot assets survive while missing entry 404 records exactly one failure write, and main CSS 404 blocks unstyled mount', async ({ page }) => {
    await installBootMutationRecorder(page)

    // 1) Release-switch scenario: cached older HTML requests /theme-boot.js?v=old00001 + /boot-loader.css?v=old00001
    // (served 200 by stable root paths) while old hashed entry chunk returns 404.
    await page.route('**/__boot-e2e-entry-404', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        headers: { 'Content-Security-Policy': PROD_CSP },
        body: buildProductionBootHarnessHtml({
          themeBootSrc: '/theme-boot.js?v=old00001',
          bootLoaderHref: '/boot-loader.css?v=old00001',
          entrySrc: '/assets/index-old-release.js',
        }),
      })
    })
    await page.route('**/boot-loader.css*', async (route) => {
      await route.fulfill({ status: 200, contentType: 'text/css; charset=utf-8', body: BOOT_LOADER_CSS })
    })
    await page.route('**/theme-boot.js*', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: THEME_BOOT_JS })
    })
    await page.route('**/assets/index-e2e.css', async (route) => {
      await route.fulfill({ status: 200, contentType: 'text/css; charset=utf-8', body: 'body { --ok: 1; }' })
    })
    await page.route('**/assets/index-old-release.js', async (route) => {
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' })
    })

    await page.goto('/__boot-e2e-entry-404', { waitUntil: 'load' })
    await expect(page.locator('#app-boot')).toHaveAttribute('data-boot-state', 'failed')
    await expect(page.locator('#app-boot')).toHaveAttribute('data-boot-failure-kind', 'entry')
    await expect(page.locator('#app-boot-error')).toBeVisible()
    await expect(page.locator('#app-boot-error-desc')).toContainText('入口脚本加载失败')
    await expect(page.locator('#app-boot-reload')).toBeVisible()
    await expect(page.locator('#root')).toBeEmpty()

    // Positive control: proves MutationObserver genuinely catches failed transitions AND
    // proves P2-2 idempotency (exactly ONE data-boot-state="failed" write across DOMContentLoaded!).
    const entryRecorder = await readBootRecorder(page)
    expect(entryRecorder.failedEvents.filter((e) => e.attr === 'data-boot-state')).toHaveLength(1)
    expect(entryRecorder.failedEvents.filter((e) => e.attr === 'hidden')).toHaveLength(1)

    // 2) Main app CSS 404 (entry JS loads cleanly, yet CSS 404 blocks React mount)
    await page.route('**/__boot-e2e-css-404', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        headers: { 'Content-Security-Policy': PROD_CSP },
        body: buildProductionBootHarnessHtml({
          entrySrc: '/assets/index-ok.js',
          appCssHref: '/assets/index-missing.css',
        }),
      })
    })
    await page.route('**/assets/index-missing.css', async (route) => {
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' })
    })
    await page.route('**/assets/index-ok.js', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript; charset=utf-8',
        body: `
          window.__monexusBoot.whenAppCssReady().then(() => {
            document.getElementById('root').innerHTML = '<main data-testid="should-not-mount">FOUC</main>';
          });
        `,
      })
    })

    await page.goto('/__boot-e2e-css-404', { waitUntil: 'load' })
    await expect(page.locator('#app-boot')).toHaveAttribute('data-boot-state', 'failed')
    await expect(page.locator('#app-boot')).toHaveAttribute('data-boot-failure-kind', 'css')
    await expect(page.locator('#app-boot-error')).toBeVisible()
    await expect(page.locator('#app-boot-error-desc')).toContainText('页面样式加载失败')
    await expect(page.getByTestId('should-not-mount')).toHaveCount(0)
    await expect(page.locator('#root')).toBeEmpty()

    const cssRecorder = await readBootRecorder(page)
    expect(cssRecorder.failedEvents.filter((e) => e.attr === 'data-boot-state')).toHaveLength(1)
    expect(cssRecorder.failedEvents.filter((e) => e.attr === 'hidden')).toHaveLength(1)
  })

  test('init failure via main.tsx missing #root writes failed state once and reload click triggers exactly one navigation', async ({ page }) => {
    await installBootMutationRecorder(page)

    let documentRequests = 0
    await page.route('**/', async (route) => {
      const req = route.request()
      if (req.resourceType() !== 'document') {
        await route.continue()
        return
      }
      documentRequests += 1
      const res = await route.fetch()
      const html = await res.text()
      const withoutRoot = documentRequests === 1 ? html.replace('<div id="root"></div>', '') : html
      await route.fulfill({ response: res, body: withoutRoot })
    })

    await page.goto('/', { waitUntil: 'load' })
    await expect(page.locator('#app-boot')).toHaveAttribute('data-boot-state', 'failed')
    await expect(page.locator('#app-boot')).toHaveAttribute('data-boot-failure-kind', 'init')
    await expect(page.locator('#app-boot-error')).toBeVisible()
    await expect(page.locator('#app-boot-error-desc')).toContainText('应用初始化异常')

    const initRecorder = await readBootRecorder(page)
    expect(initRecorder.failedEvents.filter((e) => e.attr === 'data-boot-state')).toHaveLength(1)
    expect(initRecorder.failedEvents.filter((e) => e.attr === 'hidden')).toHaveLength(1)

    // Clicking reload once must issue exactly one reload navigation (total document requests: 1 initial + 1 reload = 2)
    await page.locator('#app-boot-reload').click()
    await expect(page.locator('#app-boot')).toHaveCount(0)
    await expect(page.locator('#root')).not.toBeEmpty()
    expect(documentRequests).toBe(2)
  })

  test('init failure with cached legacy theme-boot.js writes failed state once across DOMContentLoaded and triggers single reload', async ({ page }) => {
    await installBootMutationRecorder(page)

    // Serve a faithful pre-v2 theme-boot.js watchdog (matching pre-fix origin/develop:
    // non-idempotent DOMContentLoaded failure callback, document click delegation,
    // CSS waiter activation, and no version: 2 marker).
    const legacyThemeBootJs = `
      (function () {
        var dismissed = false, failed = false, slowTimer = null, appCssWaiters = [];
        function hasPopulatedSheet(link) {
          var sheet = link && link.sheet;
          if (!sheet) return false;
          try { return !(sheet.cssRules && sheet.cssRules.length === 0); } catch (e) { return false; }
        }
        function findPendingAppCssLinks() {
          var links = document.querySelectorAll('link[data-monexus-app-css]');
          var pending = [];
          for (var i = 0; i < links.length; i++) {
            var link = links[i];
            if (link.media === 'all') continue;
            if (hasPopulatedSheet(link)) { link.media = 'all'; continue; }
            pending.push(link);
          }
          return pending;
        }
        function flushAppCssWaiters() {
          if (findPendingAppCssLinks().length > 0) return;
          var callbacks = appCssWaiters.splice(0, appCssWaiters.length);
          for (var i = 0; i < callbacks.length; i++) { try { callbacks[i](); } catch (e) {} }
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
          if (slowTimer !== null) { clearTimeout(slowTimer); slowTimer = null; }
          applyBootFailureState();
        }
        function onDocumentClick(ev) {
          var target = ev && ev.target;
          if (target && typeof target.closest === 'function' && target.closest('#app-boot-reload')) {
            window.location.reload();
          }
        }
        function onPreBootError(ev) {
          if (dismissed) return;
          var target = ev && ev.target;
          if (target && target !== window && target.tagName === 'LINK' && target.hasAttribute && target.hasAttribute('data-monexus-app-css')) {
            showBootFailure();
          }
        }
        function onPreBootRejection() { if (!dismissed) showBootFailure(); }
        document.addEventListener('click', onDocumentClick);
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
            if (slowTimer !== null) { clearTimeout(slowTimer); slowTimer = null; }
          },
          markFailed: showBootFailure,
          whenAppCssReady: function () {
            if (failed) return new Promise(function () {});
            if (findPendingAppCssLinks().length === 0) return Promise.resolve();
            return new Promise(function (resolve) { appCssWaiters.push(resolve); });
          },
        };
      })();
    `
    await page.route('**/theme-boot.js*', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: legacyThemeBootJs })
    })

    let documentRequests = 0
    await page.route('**/', async (route) => {
      const req = route.request()
      if (req.resourceType() !== 'document') {
        await route.continue()
        return
      }
      documentRequests += 1
      const res = await route.fetch()
      const html = await res.text()
      const body = documentRequests === 1 ? html.replace('<div id="root"></div>', '') : html
      await route.fulfill({ response: res, body })
    })

    await page.goto('/', { waitUntil: 'load' })
    await expect(page.locator('#app-boot')).toHaveAttribute('data-boot-state', 'failed')
    await expect(page.locator('#app-boot')).toHaveAttribute('data-boot-failure-kind', 'init')
    await expect(page.locator('#app-boot-error')).toBeVisible()
    await expect(page.locator('#app-boot-error-desc')).toContainText('应用初始化异常')

    const legacyRecorder = await readBootRecorder(page)
    expect(legacyRecorder.failedEvents.filter((e) => e.attr === 'data-boot-state')).toHaveLength(1)
    expect(legacyRecorder.failedEvents.filter((e) => e.attr === 'hidden')).toHaveLength(1)

    await page.locator('#app-boot-reload').click()
    await expect(page.locator('#app-boot')).toHaveCount(0)
    await expect(page.locator('#root')).not.toBeEmpty()
    expect(documentRequests).toBe(2)
  })
})
