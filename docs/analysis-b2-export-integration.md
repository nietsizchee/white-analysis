# B2 analiz veri dışa aktarma — entegrasyon taslağı

Bu taslak yalnızca tasarım notudur. Gerçek Worker route'una bağlanmaz, yayınlanmaz veya production D1'e uygulanmaz.

## Modül kullanımı

`server/analysis-b2-export.mjs` Worker uyumludur; Node built-in'i veya ek paket kullanmaz. D1 binding'i, saat ve opsiyonel journal snapshot'ı dependency injection ile alır.

```js
const exporter = createAnalysisB2Exporter({
  db,
  experimentId: "fixed-experiment",
  collectionPeriod: "fixed-period",
  now: () => Date.now(),
});

const pages = await exporter.exportPages({ limit: 100 });
const b1Input = mergeAnalysisB2ExportPages(pages);
```

`exportPage({ cursor })` tek sayfayı, `exportPages()` tam sayfa zincirini, `exportAll()` ise B1'e verilebilen birleştirilmiş JSON'u döndürür. Her sorgu yalnızca `SELECT` kullanır; scope, watermark, cursor konumu ve limit SQL bind parametreleridir. Tablo ve kolon adları kodda sabit allowlist'tir.

## Sayfa ve watermark sözleşmesi

- Varsayılan sayfa boyutu 100, üst sınırı 500'dür; limit her `analysis_*` tablosu için ayrı uygulanır, bir sayfada en fazla `3 × limit` analysis satırı bulunur.
- Cursor `(scan_time, primary_key)` keyset konumunu, sayfa numarasını, limit'i, scope'u, export başlangıcını ve scan watermark'ı taşır; deterministik checksum ile değiştirildiği kolayca fark edilir.
- Her sayfada aynı `experimentId`, `collectionPeriod`, `startedAt` ve `scanWatermark` bulunur.
- Export başlangıcındaki `MAX(analysis_scans.scan_time)` watermark'ından yeni olan taramalar sonraki export'a bırakılır.
- Cursor scope, watermark, limit veya checksum uyuşmazlığı reddedilir. Sayfa atlama, tekrar ve cursor döngüsü tam export sırasında hata üretir.
- Birleştirme, aynı primary key'in birebir tekrarını dedup eder; farklı içerikle tekrarını conflict olarak reddeder.
- Sayfa sıralaması/kanonik JSON üretimi ortak `server/analysis-data-contract.mjs` yardımcılarını (`compareUtf8Bytes`, `canonicalJsonStringify`) kullanır; D1, B5 ve D2 aynı `sorted-key-json-utf8-v1` deterministik sıralamayı paylaşır.

## Zaman tutarlılığı

Sayfalar ayrı SELECT'lerdir ve cross-table transaction değildir. `analysis_followups` satırları sayfa aralarında değişebilir. Bu nedenle `consistency.exactSnapshot` her zaman `false`dır; kesin snapshot garantisi verilmez. Eski `scan_time`lı geç gelişen satırlar için de anlık snapshot garantisi yoktur. Bir sayfa sorgusu başarısız olursa export tamamlanmamış sayılır, sonuç kullanılmamalı ve export yeniden başlatılmalıdır. Scan watermark yokken scoped orphan candidate/followup satırları bulunursa export açık hata ile durur; yalnızca gerçekten boş scope boş JSON üretir.

## Journal snapshot sınırı

`journal.closed`, D1'den sorgulanmaz. Yalnız server tarafından doğrulanmış, read-only ve aktif deney snapshot'ı olarak verilebilir:

```js
journalSnapshot: {
  verified: true,
  readOnly: true,
  active: true,
  ownerOnly: true,
  experimentId: "fixed-experiment",
  collectionPeriod: "fixed-period",
  closed: verifiedClosedRows,
}
```

Scope uyuşmazlığı, private/testnet/archive işareti veya token, API key, account, portfolio, workspace gibi sensitive alanlar reddedilir. Open pozisyon map'i bu modül tarafından dışa aktarılmaz; B1'de open-position kör noktası kalan bir sınırlamadır.

## Owner-only GET route taslağı

```http
GET /analysis-export?experiment_id=fixed-experiment&collection_period=fixed-period&limit=100&cursor=...
Cache-Control: no-store
```

Route'un owner-only kimlik doğrulaması, özel canlı Worker'da mevcut doğrulama mekanizmasına bırakılacaktır. Bu modül auth uygulamaz; cursor checksum'ı auth yerine geçmez. Route owner ve aktif deney yetkisini doğrulamadan modülü çağırmamalıdır. Gerçek route bağlanması, yayınlanması ve production D1 erişimi bu taslağın kapsamı dışındadır.

## B1 CLI birleştirme yolu

Tam sayfa zincirini `mergeAnalysisB2ExportPages(pages)` ile birleştirip oluşan JSON'u B1 CLI'ye verebilirsiniz:

```bash
node scripts/analysis-b1-report.mjs merged-export.json
```

Birleştirilmiş output `analysis_scans`, `analysis_candidates`, `analysis_followups` alanlarını B1'in mevcut snake_case sözleşmesiyle taşır; `now` export başlangıcını, provenance ve consistency metadata'sını korur.
