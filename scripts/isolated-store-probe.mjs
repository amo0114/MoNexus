// Deliberately separate from prod-smoke and GitHub workflows. Never infer or read a target from .env.
if (process.argv.length !== 3 || process.argv[2] !== '--isolated') {
  console.error('Use --isolated with explicit disposable loopback fixtures; see docs/operations/isolated-store-probe.md.')
  process.exitCode = 2
} else {
  const { probeIsolatedStore } = await import('../server/dist/lib/isolatedStoreProbe.js')
  const result = await probeIsolatedStore({
    origin: process.env.ISOLATED_STORE_PROBE_ORIGIN ?? '',
    scope: process.env.ISOLATED_STORE_PROBE_SCOPE ?? '',
    accessToken: process.env.ISOLATED_STORE_PROBE_SESSION ?? '',
    userId: Number(process.env.ISOLATED_STORE_PROBE_USER_ID),
    productId: Number(process.env.ISOLATED_STORE_PROBE_PRODUCT_ID),
    rechargeOrderId: process.env.ISOLATED_STORE_PROBE_RECHARGE_ORDER_ID ?? '',
  })
  console.log(JSON.stringify(result))
  process.exitCode = result.ok ? 0 : 1
}
