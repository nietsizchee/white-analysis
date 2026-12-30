# C1.2a doğrulanmış eşleşmiş panel ve korelasyon analizi

`server/analysis-c1-information.mjs` yalnızca çevrimdışı, deterministik bir eşleşmiş panel (`K` başına özellik + 4 saatlik label) ve tanımlayıcı korelasyon raporu üretir. Model eğitmez, strateji optimize etmez, eşik/politika değiştirmez, gerçek emir göndermez ve ödeme/API hizmeti kullanmaz. Tüm çıktılarda `canTrade=false`, `canChangePolicy=false`, `fitsModel=false`, `optimizesStrategy=false`, `sendsRealOrders=false`, `fabricatesHistory=false`, `usesFutureData=false` sabittir.

## Girdi sözleşmesi

`buildInformationPanel(input, options)` (aliases: `buildAnalysisC1Information`, `buildC1InformationPanel`, `createInformationPanel`, `analyzeC1Information`, default export) aşağıdaki alanları kabul eder:

- `observations` (veya `features`): C1.1b `validateIndicatorObservations` sözleşmesine uyan gözlemler. Zorunlu `evidence` alanları: `source`, `sourceVersion`, `snapshotId`, `snapshotVerified`, `asOf`, `asOfVerified`, `provenanceVerified`, `verified`, `eventTime`/`verifiedAccessAt`/`readyAt`, `unit`, `timeframe`, `lookback`, `barsAvailable`, `closed` ve mum türevleri için `candleCloseTime`/`oldestBarOpenTime`. `source="anything"` ve yanlış sürüm reddedilir; caller'ın kendi beyan ettiği `verified=true` provenance doğrulaması yerine geçmez.
- `labels` (veya `labelRecords`/`outcomes`): `K`, doğrulanmış `decisionTime`, `horizonHours=4`, `referencePrice`, `verifiedClose`, `availableAt`, `closeVerified`, `accessVerified`, `provenanceVerified` ve `endAt`/`targetTime` taşıyan 4 saatlik label kayıtları.
- `scope`: sabit `experimentId`, `collectionPeriod`, `scoreDefinitionId`. Herhangi bir kayıtta farklı değer görülürse rapor `BLOCKED` olur; dönem veya skor tanımı karıştırılmaz.
- `boundaries`: önceden sabitlenmiş UTC sınırları (`trainStartAt`, `validationStartAt`, `testStartAt`, `holdoutStartAt`, `holdoutEndAt`).
- `cutoff`: due/immature ve erişim kontrolü için sabit UTC kesim zamanı.
- `subperiods`: sabit alt dönem pencereleri (`{id, startAt, endAt}`); verilmezse `collectionPeriod` dönem kovası olarak kullanılır.
- `regimeMap`/`regimeRows`: K başına açık rejim (`positive`, `negative`, `mixed`). Yoksa `btc15mChangePct`, `eth15mChangePct` ve `breadth` gerçek özelliklerinden türetilir; eksikse `unknown`.
- `eligibleUniverse`: ayrı eligible universe K listesi.
- `journal` (`closed`/`open`) veya `journalClosed`: ayrı gerçek sanal journal kayıtları. Kapalı kayıtlar outcome/performans olarak kullanılmaz.

`K = (experimentId, scanTime, symbol)` kimliğidir. `decisionTime`, `collectionPeriod` ve `scoreDefinitionId` K'dan ayrıdır. Aynı K için farklı `decisionTime` çelişkisi `BLOCKED` üretir.

## Özellik zamanı ve eksik/çelişki davranışı

C1.1b kayıt doğrulaması aynen kullanılır: `eventTime <= verifiedAccessAt <= readyAt < decisionTime`. Aynı ms yalnız doğrulanmış `sequenceVerified=true` ve `sequence < decisionSequence` kanıtıyla kabul edilir. Gelecek veri, eksik provenance/snapshot/asOf, açık mum veya yetersiz lookback değer üretmez (`value=null`). Eksik özellik/kanıt satırı `ABSTAIN`/`paired=false` yapar; aynı K çelişkisi karantinaya alınır ve rapor `BLOCKED` olur. Eksik veri doldurulmaz, ileri taşınmaz veya interpolasyon yapılmaz. OBV ve realizedVolatility gibi doğrulanmış kaynağı olmayan göstergeler uydurulmaz; seçilirse eksik/ABSTAIN kalır. RVOL, RSI, breadth, BTC/ETH değişimleri C1.1b tanımlarındaki gerçek kaynak, birim, timeframe ve lookback kanıtıyla kullanılır.

## 4 saatlik brüt label

- `targetTime = decisionTime + 4 saat`
- `endAt = ceil(targetTime / 300000) * 300000` (5 dakika UTC ızgarası)
- `G = 100 * (verifiedClose / referencePrice - 1)`
- `Y = (G > 0)`; `G = 0` durumunda `Y=false` ve `zero=true`.

`G` brüt fiyat yönü getirisidir; net işlem kârı, ücret/maliyet sonrası getiri veya gerçekleşmiş PnL değildir. Doğrulanmış kapanış ve erişim kanıtı, `availableAt >= endAt` ve `availableAt <= cutoff` şartları aranır. `endAt`/`targetTime` 5 dakika ızgarasıyla uyuşmazsa label `invalid` olur. Geçersiz/gelecek erişimli label `late`, hedefi cutoff sonrasındaki label `immature` olur. Aynı K için birebir aynı label duplicate idempotenttir; farklı değer/kanıt çelişkisi karantinaya alınır (`BLOCKED`). Aynı K için aynı gözlem kaydı da idempotent duplicate, farklı kayıt conflict olarak işlenir.

## Sayımlar ve kapsam

Panel satırlarında `featureValid`, `validOutcome`, `paired`, `due`, `immature`, `missingFeatures`, `labelStatus`, `G`, `Y`, `zero`, `regime`, `split` ve `purgedFromTrain` bulunur. `coverage` şu sayımları genel, dönem ve rejim kovalarında verir: `observedRows`, `due`, `immature`, `validOutcome`, `featureValid`, `paired`, `missing`, `missingOutcome`, `missingFeature`, `unknownDecisionTime`, `outcomeCoverage`, `pairedCoverage`.

Eksik outcome sıfır sayılmaz (`missingOutcomeIsNotZero=true`); satırda `G=null` olur. Eşikler: genel paired ve outcome kapsaması >= %95, sabit alt dönem ve rejim kapsaması >= %90. Aksi halde kapsam kararı ve genel rapor `ABSTAIN` olur. Eligible universe, gözlenen adaylar ve kapalı sanal journal kayıtları ayrı bölümlerde tutulur ve birbirinden türetilmez.

## Train, purge/embargo ve kilitli holdout

Bölünme `scanTime` üzerinden yapılır; aynı scan asla bölünmez. İstatistikler yalnızca train/development döneminde hesaplanır. Purge/embargo kuralı:

`decisionTime < validationStart - (24 saat + 5 dakika)`, `endAt < validationStart` ve `availableAt < validationStart`.

Bu şartı sağlamayan train satırları `purgedFromTrain=true` olur ve korelasyon örneklemine girmez. Holdout kilitlidir: panel satırları, ham gözlem değerleri ve label kayıtları açığa çıkmaz; yalnızca `locked=true`, sayım/özet metadata ve SHA-256 hash raporlanır. `validation.observations`, `labels.rows` ve `panel.rows` holdout kayıtlarını içermez.

## Korelasyon ve istatistik sözleşmesi

- Yalnızca train, purge dışı ve çelişkisiz satırlar kullanılır.
- Aynı scan'de en az 5 geçerli ortak gözlem gerekir; daha az olan scan destek dışıdır ve `excludedScans` altında gerekçesiyle raporlanır.
- Scan-equal ağırlık: dahil her scan toplam ağırlık 1, her satır `1/n_scan` ağırlığı alır. `scanCountIsIndependenceProof=false`, `independenceClaimed=false`; bağımsız örnek sayısı uydurulmaz.
- Spearman: ortalama sıra (average ties) ile ağırlıklı hesaplanır. Kendall tau-b: eşitlik düzeltmeli (tied X/Y ayrı) ağırlıklı tau-b hesaplanır.
- Sabit/sıfır varyanslı veya yetersiz destekli değişkende korelasyon `null` ve `ABSTAIN` olur.
- Korelasyon matrisi tüm göstergeler için aynı ortak K kümesini kullanır; her hücre kendi `support` nesnesinde `n`, `scanCount` ve `commonKHash` taşır. Farklı destekli örnekler tek matriste karıştırılmaz.
- Per-symbol zaman serisi her gösterge için kendi geçerli gözlem desteğini ve en az 5 gözlem şartını taşır; yetersizse `ABSTAIN` olur.
- Pooled regime duyarlılığı rejim ve gösterge bazında ayrı raporlanır; yetersiz destek, işaret değişimi (`sign_reversal`) ve büyüklük duyarlılığı (`magnitude_sensitive`) ayrıca işaretlenir.
- `|rho|` veya `|tau-b| >= 0.90` çiftler `redundant` olarak işaretlenir; göstergeler otomatik silinmez veya seçilmez (`autoRemoved=false`).

## Deterministik hash ve API

Girdi sırası değişse de panel satırları, kapsam, korelasyon hücreleri ve `canonicalHash` aynıdır. `hashes` içinde `canonical`, `panel`, `observedCandidates`, `eligibleUniverse`, `journalClosed`, `labels`, `holdout` ve `validation` hash'leri bulunur. `status` değeri `OK`, `ABSTAIN` veya `BLOCKED` olur; `reasons` kodları kararın nedenini taşır.

Dışa aktarılanlar: `buildInformationPanel`, `resolveTarget4h`, `computeGrossLabel`, `averageRanks`, `weightedSpearman`/`spearmanCorrelation`, `weightedKendallTauB`/`kendallTauB`, sabitler ve `ANALYSIS_C1_INFORMATION_SAFETY`.

## Sınırlamalar

- Bu modül nedensellik veya yatırım tavsiyesi iddia etmez; tanımlayıcı korelasyon ve veri kalitesi raporudur.
- Scan sayısı bağımsız örnek değildir; çıkarımsal güven/aralık veya performans tahmini üretilmez.
- Model fit, özellik seçimi, strateji optimizasyonu, eşik değişimi, gerçek emir ve ödeme/API çağrısı yoktur.
- Holdout bilinçli olarak kilitlidir; holdout üzerinde istatistik/korelasyon hesaplanmaz veya kayıt/değer açığa çıkarılmaz.
- Gross getiri net kâr değildir; işlem maliyeti, kayma ve vergi hesaba katılmaz.

Testler `tests/analysis-c1-information.test.cjs` dosyasındadır; mevcut C1.1b ve diğer testler korunur.
