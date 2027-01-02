# B5.2 güvenli salt okunur export route

`server/analysis-b5-export-route.mjs`, B2 export modülünü Worker uyumlu, salt okunur bir owner-only GET route'u olarak sunar. Ağ, deployment, cron, D1 yazımı, portföy, Testnet/Futures, gerçek emir veya ücretli servis içermez. Bu modül `worker.mjs` içine bağlanmadı; yalnız bağımlılık enjeksiyonlu route handler'ı ve testleri sağlar.

## Dışa açılan API

- `createAnalysisB5ExportRoute(options)` → `{ handle(request), fetch(request) }`
- `handleAnalysisB5ExportRequest(request, options)` → `Response`
- `ANALYSIS_B5_EXPORT_ROUTE_VERSION = "analysis-b5-export-route-v1"`

Tüm bağımlılıklar çağıran tarafından verilir:

```js
const route = createAnalysisB5ExportRoute({
  db,                       // dependency-injected D1 binding (salt SELECT)
  ownerId: "owner-1",       // tek yetkili owner kimliği
  ownerAuth: async request => ({ verified: true, owner: true, userId: "owner-1" }),
  now: () => Date.now(),    // dependency-injected clock (fonksiyon veya UTC ms/ISO)
  activeScope: { active: true, experimentId: "fixed-exp", collectionPeriod: "fixed-period" },
  verifyActiveScope: async scope => scope.experimentId === "fixed-exp" &&
    scope.collectionPeriod === "fixed-period", // opsiyonel ek aktif scope doğrulaması
  journalSnapshot: undefined, // yalnız açık doğrulanmış aktif scope snapshot'ı
  getJournalSnapshot: undefined, // alternatif async provider
  maxLimit: 500,
  synthetic: false,
});

const response = await route.handle(request);
```

`ownerAuth(request)` sonucu `{ verified: true, owner: true, userId }` olmalıdır. `null`, `false`, `{ authenticated: false }` anonim olarak 401; owner olmayan veya `ownerId` ile eşleşmeyen kullanıcı 403 alır. Owner doğrulanmadan hiçbir DB çağrısı yapılmaz; yalnız GET kabul edilir, diğer method'lar 405 ve `Allow: GET` döner.

## İstek sözleşmesi

```http
GET /analysis-export?experiment_id=fixed-exp&collection_period=fixed-period&limit=100&cursor=...
Cache-Control: no-store
```

- Yalnız `experiment_id`, `collection_period`, `limit`, `cursor` parametreleri kabul edilir. Bilinmeyen parametre, tekrar, eksik scope ve geçersiz limit reddedilir.
- `limit` varsayılan 100, üst sınır 500'dür. Cursor ile devam ederken `limit` verilmezse cursor'daki limit kullanılır; verilirse cursor limitiyle eşleşmelidir.
- Cursor `analysis-b2-export-v1` formatındadır: checksum, scope, limit, sayfa numarası, `startedAt` ve `scanWatermark` taşır. Bozuk JSON, değiştirilmiş checksum, scope/limit/watermark uyuşmazlığı DB çağrısı yapılmadan veya B2 doğrulamasında reddedilir.
- Her başarılı yanıt `Cache-Control: no-store`, `Pragma: no-cache`, `X-Content-Type-Options: nosniff` başlıklarını taşır.

## Yanıt ve B5.1 kanıt uyumu

Başarılı yanıt:

```json
{
  "version": "analysis-b5-export-route-v1",
  "status": "OK",
  "readOnly": true,
  "selection": "SELECT_ONLY",
  "canTrain": false,
  "canTrade": false,
  "prospectiveEvidence": false,
  "historicalRecordsAreNotProspective": true,
  "scope": { "experimentId": "...", "collectionPeriod": "..." },
  "dataContract": {
    "version": "analysis-data-contract-v1",
    "canonicalization": "sorted-key-json-utf8-v1",
    "hashAlgorithm": "SHA-256",
    "rawSource": { "sha256": "...", "scope": "b2_export_page_raw_bytes_utf8", "encoding": "utf8" },
    "canonicalData": { "sha256": "...", "scope": "b2_export_page_canonical_json", "encoding": "utf8" },
    "synthetic": false
  },
  "acquisition": { "requestStartedAt": 0, "exportStartedAt": 0, "pageAcquiredAt": 0, "clock": "dependency_injected_clock" },
  "page": { "...": "B2 analysis-b2-export-v1 sayfası" },
  "rawBytes": { "bytes": "...", "encoding": "utf8" },
  "evidence": {
    "algorithm": "SHA-256",
    "rawSha256": "...",
    "canonicalPageSha256": "...",
    "canonicalization": "sorted-key-json-utf8-v1",
    "dataContractVersion": "analysis-data-contract-v1",
    "pageChain": { "page": 1, "cursor": null, "nextCursor": "...", "requestStartedAt": 0, "exportStartedAt": 0, "pageAcquiredAt": 0, "scanWatermark": 0 },
    "exactSnapshot": false,
    "snapshotGuarantee": "none",
    "journalIncluded": false,
    "prospectiveEvidence": false
  }
}
```

- `page`, B2'nin gerçek sayfa çıktısıdır; sabit tablo/kolon allowlist'i, bind `SELECT`, bounded keyset pagination ve deterministic cursor B2'den gelir.
- `rawBytes.bytes` sayfanın birebir JSON byte'larıdır; `evidence.rawSha256` bu byte'ların SHA-256 değeridir. `evidence.canonicalPageSha256` sıralı anahtarlı canonical JSON hash'idir. Kanonikleştirme ortak `server/analysis-data-contract.mjs` modülünden gelir (`sorted-key-json-utf8-v1`, UTF-8 byte sıralı anahtarlar); `dataContract` ham bayt ve kanonik veri hash'lerini ayrı kapsam ve alanlarda bağlar. `rawSource.sha256` `evidence.rawSha256` ile, `canonicalData.sha256` `evidence.canonicalPageSha256` ile eşleşmek zorundadır; B5.4 okuyucusu bu bağlamayı ve `synthetic` niteliğini doğrular.
- `acquisition.exportStartedAt` ve `acquisition.startedAt`, ilk istekte sabitlenen export cutoff'udur. Sayfa zinciri boyunca aynı kalır ve hiçbir geç sayfa bunu ileri almaz.
- `acquisition.requestStartedAt` her HTTP isteğinde DB çağrısından önce okunur.
- `acquisition.pageAcquiredAt` yalnız SELECT tamamlandıktan sonra okunur. Bu üç zaman ayrıdır: istek başlangıcı, sabit cutoff ve gerçek sayfa erişimi.
- İlk sayfada `requestStartedAt===exportStartedAt` zorunludur. Cursor sayfalarında `requestStartedAt>=exportStartedAt` ve `pageAcquiredAt>=requestStartedAt` zorunludur. `pageAcquiredAt` cutoff'tan veya istek başlangıcından geriye giderse route `409`, `status:"BLOCKED"`, `code:"clock_regressed"` döner. `cutoffExtended` her zaman `false` kalır.
- `evidence.pageChain` aynı ayrımı `requestStartedAt`, `exportStartedAt`, `pageAcquiredAt`, `clockMonotonic`, `latePage`, `accessAfterStart`, `cutoffExtended=false` ve `lateEvidenceChecked=true` ile taşır.
- `pageChain` sayfa numarası, cursor/nextCursor, `done`, `startedAt`, `scanWatermark`, cursor scope ve watermark doğrulama sonucunu taşır. Çok sayfalı export B5.1'de `mergeAnalysisB2ExportPages(rawPages)` ile birleştirilebilir.
- Route exact snapshot iddia etmez: `exactSnapshot=false`, `snapshotGuarantee="none"`, `consistency.crossTableTransaction=false`, `lateArrivingRowsNotSnapshotGuaranteed=true` korunur.
- B5.1 manifest bağlaması için istemci, sayfaların `rawBytes.bytes` değerlerini sırayla birleştirip `manifest.rawSha256` yazar; `auditSnapshot` sonucundaki `snapshotId` değerini `manifest.canonicalContentSha256` ve `manifest.rawContentBinding.canonicalContentSha256` alanlarına bağlar. Test bunu 2+ sayfa ile B4 audit ve B5.1 export/audit aşamalarında doğrular.
- Export edilen geçmiş kayıtlar yeni prospective kanıt sayılmaz. Route tahmin kaydetmez, checkpoint ilerletmez ve geçmiş başarıyı değiştirmez.

## Journal.closed sınırı

`journal.closed` yalnız `getJournalSnapshot` veya `journalSnapshot` ile açıkça doğrulanmış ve aktif scope'a ait bir snapshot geldiğinde sayfa 1'e eklenir. Snapshot `verified=true`, `readOnly=true`, `active=true`, `ownerOnly!==false`, `private/testnet/archive` işaretsiz, aktif `experimentId/collectionPeriod` ile eşleşen ve hassas anahtar içermeyen bir nesne olmalıdır. Doğrulama başarısızsa journal alanı yanıta hiç eklenmez (`journalIncluded=false`). Böylece doğrulanmamış journal verisi uydurulmaz.

## Güvenlik ve hata davranışı

- D1 yalnız sabit kolon listeleriyle `SELECT` eder; route hiçbir yazma, `run`, `batch` veya DDL çağrısı yapmaz.
- API key, token, access key, secret, private portfolio, workspace, arşiv ve Testnet alanları seçilen kolon allowlist'i dışında kalır; hassas anahtar içeren JSON hücreleri `unsafe_export_field` ile reddedilir. Route log yazmaz, response'u tekrar hassas anahtar taramasından geçirir ve hata mesajlarını sabit güvenli metinlerden üretir.
- Eksik DB bağlantısı, kesinti veya DB hatası `503` ve `status:"BLOCKED"` ile güvenli biçimde döner; `exportIncomplete=true`, `discardIncompleteExport=true`, `exactSnapshot=false` taşır ve kısmi sonuç kullanılmamalıdır.
- Değişen follow-up sayfalar arasında sessiz snapshot olarak sunulmaz; B2 consistency `followupsMutableBetweenPages=true`, `exactSnapshot=false` kalır. Çelişkili duplicate sayfalar B2 merge'de `followup_changed_during_export` verir ve B5.1 `BLOCKED` olur.
- Geç sayfa eski cutoff'a sızamaz. Sayfadaki `analysis_scans`, `analysis_candidates`, `analysis_followups` ve `journal.closed` satırlarında `observed_at`, `candle_close_time` veya journal `scan_time` değeri `startedAt` sonrasındaysa route `409` ve `status:"BLOCKED"`, `code:"late_page_after_cutoff"` döner; `exportIncomplete=true`, `discardIncompleteExport=true` olur. Geç sayfanın erişim zamanı export başlangıcından önceyse `409` ve `code:"page_access_before_start"` döner. SELECT sonrası clock geriye giderse veya satırın gözlem zamanı sayfanın `pageAcquiredAt` değerinden sonraysa `409` ve `code:"clock_regressed"` döner.
- Yanlış scope, aktif olmayan scope, diğer kullanıcı, anonim istek, yanlış method ve cursor scope uyuşmazlığı reddedilir; yetkisiz isteklerde DB sorgu sayısı sıfırdır.

## Testler

`tests/analysis-b5-export-route.test.cjs` sentetik D1 (node:sqlite + fake D1) ile şunları kapsar: yetkisiz/anonim/yanlış method ve sıfır DB sorgusu, çok sayfalı pagination ve cursor-scope-watermark zinciri, cursor hataları ve değiştirilmiş cursor, 2+ sayfa B5.1 raw page/raw hash/canonical bağlaması, kesinti, değişen follow-up ve çelişkili export, hassas alanlar, journal.closed doğrulaması, yanlış scope, export başlangıcı/sayfa erişim zamanı ayrımı, geri giden clock, geç sayfa cutoff ihlali ve salt okunurluk (`mutations=0`, `run=0`, `batch=0`, yalnız bind `SELECT`).
