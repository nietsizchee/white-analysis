# B5.4 güvenilir export köprüsü

`server/analysis-b5-trusted-reader.mjs`, yetkili B5.2 çok sayfalı export yanıtlarını bağımsız olarak doğrular ve B5.3 döngüsüne bağlar. Ağ, D1 yazımı, deployment, portföy, Testnet/Futures, gerçek emir, ücretli servis veya model seçimi yoktur. `canTrade=false` ve `canChangePolicy=false` her sonuçta korunur.

## Dışa açılan API

- `verifyB5ExportChain({ responses, scope, manifest, featureEvents })` → sayfa/hash/manifest/audit doğrulaması
- `createTrustedB5ExportReader(options)` → `{ read, exportReader }`
- `ANALYSIS_B5_TRUSTED_READER_VERSION = "analysis-b5-trusted-reader-v1"`

```js
const reader = createTrustedB5ExportReader({
  responses,                    // yetkili B5.2 route yanıtları, sırayla
  manifest,                     // B4 audit manifest'i
  featureEvents,                // doğrulanmış B3 feature kanıtı
  protocol,                     // B5.1 fold/inference/replay/shadow protokolü
  scope: { experimentId, collectionPeriod },
  runAt,
  nullControl,                  // B4.4 null-control kanıtı
  recordings,                   // gerçek kayıt zamanı ve recordingId taşıyan kayıtlar
  evidence: { access: { records: accessRecords } },
});
const bundle = await reader.read({ scope, runAt });
```

`bundle.status="OK"` yalnızca tüm sayfa zinciri, raw byte hash'i, manifest bağlaması, B4 audit'i ve B5.1 model kanıtları doğrulandığında döner. Hazır `evidenceValid=true` veya benzeri bir bayrak tek başına kabul edilmez.

## Sayfa ve zaman doğrulaması

- Sayfa numaraları 1..N kesintisiz olmalıdır. `cursor`, `nextCursor`, `startedAt`, `scanWatermark` ve scope her sayfada aynı zinciri izler.
- `rawBytes.bytes === JSON.stringify(page)` olmalıdır. `rawSha256` ve `canonicalPageSha256` yerel olarak yeniden hesaplanır.
- Sayfa birleşimi `mergeAnalysisB2ExportPages` ile yeniden yapılır ve manifest'in `rawSha256`, `canonicalContentSha256`, `rawContentBinding` değerleri B4 audit ile karşılaştırılır.
- B4 audit `status="OK"`, `rawHashVerified=true`, `coverage.rawPagesVerified=true`, `coverage.pageChainVerified=true` ve `exactSnapshot=false` olmalıdır.
- Her sayfada `requestStartedAt`, `exportStartedAt` ve `pageAcquiredAt` ayrıdır. `requestStartedAt` önceki sayfanın `pageAcquiredAt` değerinden geriye gidemez. `pageAcquiredAt`, `requestStartedAt` veya `exportStartedAt` değerinden önce olamaz. `cutoffExtended=true` yasaktır.
- Sayfa satırlarındaki `observed_at`, `candle_close_time` ve journal `scan_time` değerleri sabit cutoff'tan sonra olamaz. Her sayfanın erişim zamanı gerçek cutoff'a göre değerlendirilir; eski cutoff ileri alınmaz.
- `pageAcquiredAt > runAt` ise saat kanıtı güvenilir değildir ve sonuç `BLOCKED` olur.

## Eksik, bozuk ve yetersiz veri

- Sayfa listesi boşsa, son sayfa `done=true` değilse veya cursor zinciri tamamlanmıyorsa sonuç `ABSTAIN` olur. Son checkpoint değişmez.
- Hash, raw byte, canonical bağlama, scope, watermark veya cursor çelişkisi `BLOCKED` olur. Son checkpoint değişmez.
- B5.1 `export`, `audit`, `b1`, `b3`, `labels`, `folds`, `baseline`, `inference` aşamalarından biri `BLOCKED` ise sonuç `BLOCKED`; `ABSTAIN` ise sonuç `ABSTAIN` olur.
- `baseline`, `inference`, `nullControl` veya `replay` kanıtı eksik/`OK` değilse sonuç `ABSTAIN` olur ve olay üretilmez. Rapor yalnız betimsel kalır.
- Holdout kilitli kalır. `holdout.locked=true` ve `modelSuitability.holdoutLocked=true` dışa açılmaz.

## Prospective tahmin sözleşmesi

- Tahmin yalnız doğrulanmış fold test kayıtları, dondurulmuş baseline, doğrulanmış feature snapshot ve gerçek kayıt zamanı ile üretilir.
- Her kayıt `recordingVerified=true`, `recordingId` ve gerçek `recordedAt` taşımalıdır. `recordedAt` karar zamanından önce, sonuçtan sonra veya `runAt` sonrasında olamaz.
- `recordedAt >= decisionTime + 4h` olan kayıt geriye dönük backfill sayılır ve reddedilir. Tahmin sonucu görmeden, kayıt zamanıyla ledger'a yazılır.
- Etiket olayları yalnız tahmin anahtarları için üretilir. Etiketin `availableAt` değeri hedef kapanıştan önce olamaz.
- Doğrulanmış kayıt yoksa tahmin üretilmez; `descriptiveOnly=true` ve `ABSTAIN` döner. Geçmiş tahmin uydurulmaz, mevcut tahmin değiştirilmez.

## Durum ve sınırlamalar

B5.3 durum raporu `dataQuality`, `maturation`, `modelSuitability` ve `lastRun` alanlarını gösterir. `modelSuitability.automaticApply=false`, `policyChanged=false`, `thresholdChanged=false` kalır. Model kanıtı yetersizse `ABSTAIN` olur; holdout açılmaz.

Sınırlamalar:

- Yalnız offline sentetik D1, sahte clock ve CAS storage ile test edilir. Gerçek D1/Worker bağlantısı yoktur.
- `createTrustedB5ExportReader` ağ çağrısı yapmaz; yetkili yanıtları çağıran taraf sağlar.
- Bu modül yatırım tavsiyesi, model seçimi, eşik/strateji/politika değişikliği veya otomatik işlem yetkisi vermez.
