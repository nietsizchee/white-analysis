# B5.3 otomatik shadow öğrenme döngüsü

`server/analysis-b5-shadow-loop.mjs`, B4.7 checkpoint'ini B5.1/B5.2 kanıt akışıyla otomatik çalıştıran çevrimdışı döngüdür. Ağ, D1 yazımı, cron bağlantısı, deployment, portföy, Testnet/Futures, gerçek emir ve ücretli servis yoktur. `canTrade=false` ve `canChangePolicy=false` her sonuçta korunur.

## Dışa açılan API

- `runScheduledShadowCycle(options)` → döngü sonucu
- `createShadowCheckpointStore({ backend, clock, leaseTtlMs })` → kalıcı checkpoint store'u
- `createInMemoryShadowStorage()` → test/offline CAS backend'i
- `buildShadowLoopStatusReport({ store, clock, scope })` → salt okunur durum raporu
- `createShadowLoopTimer({ run, clock, intervalMs, setInterval, clearInterval })` → zamanlayıcı adaptörü
- `ANALYSIS_B5_SHADOW_LOOP_VERSION = "analysis-b5-shadow-loop-v1"`
- `ANALYSIS_B5_SHADOW_STORE_VERSION = "analysis-b5-shadow-store-v1"`
- `ANALYSIS_B5_SHADOW_STATUS_VERSION = "analysis-b5-shadow-status-v1"`

Tüm zaman, export ve depolama bağımlılıkları çağıran tarafından enjekte edilir.

## Döngü sözleşmesi

```js
const backend = createInMemoryShadowStorage();
const store = createShadowCheckpointStore({ backend, clock: () => now });
const result = await runScheduledShadowCycle({
  store,
  clock: () => now,
  scope: { experimentId: "fixed-exp", collectionPeriod: "fixed-period" },
  runId: "shadow-period-key",
  exportReader: async ({ scope, runAt, checkpoint }) => ({
    status: "OK",
    scope,
    events: [],        // B4.7 prediction/label/risk_veto olayları
    evidence: {},      // B4.4/B4.5/B4.6 kanıtları
    period: { startAt, endAt },
    nextPeriod: { startAt, endAt },
  }),
});
```

- Clock her çalıştırmada bir kez okunur ve `runAt` sabitlenir. Aynı `runId` aynı istek ile tekrarlandığında B4.7 `idempotent=true` döner; checkpoint ve rapor değişmez.
- Farklı istek aynı `runId` ile gelirse `run_id_conflict` ABSTAIN olur.
- `runAt`, son başarılı çalıştırmanın `lastRun.runAt` değerinden küçükse `run_time_regressed` BLOCKED olur.
- Tahminler sonuçtan önce ledger'a yazılır. Sonuç etiketi yoksa döngü ABSTAIN olur ama kabul edilen yeni tahmin varsa checkpoint ilerler. Geçmiş tahmin, backfill veya yeni revision uydurulmaz.
- Eksik export/reader `export_missing` ile ABSTAIN döner ve checkpoint'i ilerletmez. Bozuk kanıt, hash/version/scope uyuşmazlığı BLOCKED döner ve son geçerli checkpoint korunur.

## Kalıcı checkpoint ve lease/CAS

Store kaydı `analysis-b5-shadow-store-v1` sürümü, scope, monoton `revision`, B4.7 checkpoint'i, `checkpointHash`, son çalıştırma özeti, lease ve `recordHash` taşır. Her yazma `expectedRevision` ile compare-and-swap yapar.

- `acquireLease({ scope, owner, runId, now, ttlMs })`: aktif lease başka sahipteyse `lease_held` döner ve yazma yapılmaz. Süresi dolmuş lease çökme sonrası devralınabilir.
- `commit({ scope, owner, expectedRevision, checkpoint, report, status, now })`: yalnız lease sahibi ve beklenen revision ile yazar. Hash doğrulaması başarısızsa veya CAS çakışırsa yazmaz; eski checkpoint kalır.
- `releaseLease(...)`: lease'i temizler. `finally` bloğu normal ve hatalı çıkışta lease'i bırakır.
- Aynı checkpoint hash'i tekrar yazılmaz; `idempotent=true` döner.

Backend sözleşmesi `read(key)` ve `compareAndSwap(key, expectedRevision, nextRecord)` fonksiyonlarıdır. Bu görevde gerçek D1/Worker bağlantısı yoktur; üretim için ayrı ve geri alınabilir bir migration gerekir.

## Salt okunur durum raporu

`buildShadowLoopStatusReport` yalnız `store.status(scope)` okur. Rapor `status`, `generatedAt`, `storage.revision`, `checkpoint.checkpointHash`, `completedCycles`, `ledgerEvents`, `lastRun`, lease ve güvenlik bayraklarını verir. Ayrıca `dataQuality` (ledger olayları, prediction/label/risk_veto sayıları, karantina, çakışma ve eksik etiketler), `maturation` (4h olgunlaşma, etiketlenen/bekleyen/gelecek tahminler) ve `modelSuitability` (model kanıtı yeterli mi, yalnız aday mı) alanlarını gösterir. `readOnly=true`, `canTrade=false`, `canChangePolicy=false`, `canTrain=false` sabittir. `modelSuitability.automaticApply=false`, `policyChanged=false`, `thresholdChanged=false`, `holdoutLocked=true` kalır. Bozuk store `status:"BLOCKED"` döner; rapor hiçbir yazma yapmaz.

## Zamanlayıcı adaptörü

`createShadowLoopTimer` `setInterval`/`clearInterval` ve `clock` enjeksiyonu kabul eder. Aynı anda ikinci `tick` çalışmaz; `skipped=true`, `reason:"run_in_progress"` döner. `start()` ve `stop()` idempotenttir. Hata durumunda `status:"BLOCKED"` ve `issues:["timer_run_error"]` üretir; döngüyü durdurmaz.

## Testler ve sınırlamalar

`tests/analysis-b5-shadow-loop.test.cjs` şunları kapsar: tahminlerin sonuçtan önce yazılması, kalıcı checkpoint, salt okunur rapor ve yazma yapmaması, aynı `runId` idempotence'ı, yeniden başlatma sonrası devam, süresi dolmuş lease devralma, eşzamanlı çalışmanın `lease_held` ile engellenmesi, bozuk hash/version/scope, eksik veri ABSTAIN, bozuk kanıt BLOCKED, son geçerli checkpoint korunması, geri giden zaman reddi ve zamanlayıcı çakışma koruması.

Sınırlamalar:

- Yalnız offline sentetik veya dışa aktarılmış veriyle çalışır; gerçek D1, cron, deployment, canlı site, portföy, Testnet/Futures ve gerçek emir yoktur.
- `exportReader` çağıran tarafından sağlanır; B5.2 route'unu ağ üzerinden çağırmaz.
- Bu modül yatırım tavsiyesi, model seçimi, eşik/strateji/politika değişikliği veya otomatik işlem yetkisi vermez.
