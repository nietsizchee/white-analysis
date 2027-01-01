# AKELMA C6.1 — token ekonomisi ve güvenilir temel analiz verileri

`server/analysis-c6-1-token-fundamentals.mjs` çevrimdışı, deterministik ve salt araştırma modülüdür. Ayrı bir temel veri registry'si ve kanıt doğrulama katmanı sağlar. Varlık türüne göre anlamlı metrikleri ayırır, sabit formül/birim/para birimi/dönem tanımlarını denetler, kaynak kanıtını ve revizyon geçmişini doğrular. Ağ çağrısı, ücretli API, özel anahtar, canlı veri bağlantısı, al/sat sinyali, kârlılık iddiası, ağırlık veya portföy değişikliği, gerçek emir, D1 yazımı, Testnet veya canlı site bağlantısı yoktur. C6.2'ye, main'e, canlı siteye, portföye, Testnet'e, ücretli hizmete ve Dark Analysis'e dokunmaz.

## Sabit protokol ve güvenlik bayrakları

`C6_1_PROTOCOL` ve `C6_1_PROTOCOL_HASH` sabittir. Ana kurallar:

- `assetTypes`: `NETWORK_ASSET` (BTC gibi ağ varlığı), `DEFI_PROTOCOL` (DeFi protokolü), `OTHER_TOKEN` (diğer token türleri).
- `C6_1_SAFETY`: `canTrade=false`, `order=null`, `networkUsed=false`, `liveConnection=false`, `usesPaidService=false`, `usesPrivateKey=false`, `usesFutureData=false`, `callerClaimsTrusted=false`, `fabricatesZero=false`, `treatsMissingAsZero=false`, `treatsNotApplicableAsZero=false`, `acceptsLaterRevisionAsKnownAtDecision=false`, `treatsCandidateSourceAsDeployed=false`, `sourcesDeployed=false`, `producesTradingSignal=false`, `profitabilityClaim=false`, `changesWeights=false`, `changesPortfolio=false`, `changesStrategy=false`, `writesD1=false`, `testnetUsed=false`, `researchOnly=true`.
- `forbiddenOverrides`: `protocolOverrides`, `metricOverrides`, `formulaOverrides`, `unitOverrides`, `currencyOverrides`, `periodOverrides`, `applicabilityOverrides`, `sourceOverrides`, `revisionOverrides`, `weightOverrides`, `weights`, `tradingSignal`, `signal`, `order` gibi alanlar `rule_override_forbidden` ile reddedilir.
- Çağıranın `canTrade=true`, `weightChange=true`, `changesWeights=true`, `changesPortfolio=true`, `profitabilityClaim=true`, `tradingSignal` non-null, `liveConnection=true`, `networkUsed=true`, `sourcesDeployed=true`, `apiKey`/`privateKey`/`secret` gibi alanları `ABSTAIN` üretir.
- `holdoutUse`, `parameterOptimization`, `promotionUse` yasaktır.

## Metrik registry'si ve varlık türü ayrımı

Sabit `C6_1_METRIC_DEFINITIONS` her metrik için `formulaId`, formül metni, `unit`, `currency`, `periodKind` ve `applicableTo` taşır. Uygulanamaz metrik `NOT_APPLICABLE` (değer `null`), eksik veri `UNKNOWN` (değer `null`) döner; sıfır uydurulmaz.

### Gözlemlenen (kaynak raporlu) metrikler

| Metrik | Uygulandığı varlık | Birim / para birimi | Dönem | Formül / anlam |
| --- | --- | --- | --- | --- |
| `priceUsd` | Tümü | USD / USD | `point_in_time` | `asOf` anındaki kaynak raporlu piyasa fiyatı; ortalama veya interpolasyon yok |
| `circulatingSupply` | Tümü | TOKEN / ASSET_UNITS | `point_in_time` | `asOf` anındaki dolaşımdaki arz |
| `totalSupply` | Tümü | TOKEN / ASSET_UNITS | `point_in_time` | `asOf` anındaki toplam arz |
| `maxSupply` | Tümü | TOKEN / ASSET_UNITS | `point_in_time` | `asOf` anındaki azami arz |
| `circulatingSupplyStart` | Tümü | TOKEN / ASSET_UNITS | `window_start` | Enflasyon penceresi başındaki dolaşımdaki arz; `asOf = period.startTime` |
| `circulatingSupplyEnd` | Tümü | TOKEN / ASSET_UNITS | `window_end` | Pencere sonundaki dolaşımdaki arz; `asOf = period.endTime` |
| `unlockAmountNextWindow` | `DEFI_PROTOCOL`, `OTHER_TOKEN` | TOKEN / ASSET_UNITS | `scheduled_interval` | Kayıtlı kilit açma penceresinde planlanan yerel token miktarı; `asOf = period.startTime` |
| `transactionVolumeUsd` | `NETWORK_ASSET` | USD / USD | `interval` | Kayıtlı aralıkta zincir üstü transfer/işlem hacmi; `asOf = period.endTime` |
| `realizedCapUsd` | `NETWORK_ASSET` | USD / USD | `point_in_time` | Gerçekleşmiş piyasa değeri |
| `tvlUsd` | `DEFI_PROTOCOL` | USD / USD | `point_in_time` | Kilitli toplam değer |
| `protocolFeesUsd` | `DEFI_PROTOCOL` | USD / USD | `interval` | Kayıtlı aralıkta protokol ücretleri |
| `protocolRevenueUsd` | `DEFI_PROTOCOL` | USD / USD | `interval` | Kayıtlı aralıkta protokol geliri |

### Türetilmiş metrikler (sabit formül)

Türetilmiş metrikler için gözlem kabul edilmez; çağıran `marketCapUsd`, `fdvUsd`, `nvt`, `mvrv` gibi türetilmiş bir metriği gözlem olarak verirse `derived_metric_supplied` ile `ABSTAIN` olur. Türetilmiş değerler yalnız doğrulanmış girdilerden hesaplanır.

| Metrik | Uygulandığı varlık | Birim / para birimi | Sabit formül |
| --- | --- | --- | --- |
| `marketCapUsd` | Tümü | USD / USD | `circulatingSupply * priceUsd` |
| `fdvUsd` | Tümü | USD / USD | `totalSupply * priceUsd` (FDV bu modülde toplam arz üzerinden tanımlıdır; `maxSupply` ayrı raporlanır) |
| `supplyInflation` | Tümü | RATIO / NONE | `(circulatingSupplyEnd - circulatingSupplyStart) / circulatingSupplyStart` |
| `supplyInflationAnnualized` | Tümü | RATIO_ANNUALIZED / NONE | `supplyInflation * (31536000000 ms / (period.endTime - period.startTime))` |
| `tokenUnlockRatio` | `DEFI_PROTOCOL`, `OTHER_TOKEN` | RATIO / NONE | `unlockAmountNextWindow / circulatingSupply` |
| `averageDailyTransactionVolumeUsd` | `NETWORK_ASSET` | USD / USD | `transactionVolumeUsd * (86400000 ms / (period.endTime - period.startTime))` |
| `nvt` | `NETWORK_ASSET` | RATIO / NONE | `marketCapUsd / averageDailyTransactionVolumeUsd` |
| `mvrv` | `NETWORK_ASSET` | RATIO / NONE | `marketCapUsd / realizedCapUsd` |

Kurallar:

- `supplyInflation` için `circulatingSupplyStart` ve `circulatingSupplyEnd` aynı `periodId` ve aynı pencere sınırlarını taşımalıdır; farklıysa `inflation_window_period_mismatch` ile `ABSTAIN` olur.
- Türetilmiş metrik girdisi eksikse sonuç `UNKNOWN` ve değer `null` olur (`missing_input:...`).
- Sıfır payda (`circulatingSupplyStart = 0`, `realizedCapUsd = 0`, `averageDailyTransactionVolumeUsd = 0`) `UNKNOWN` ve `zero_denominator` döner; sıfır, sonsuz veya uydurma oran üretilmez.
- `UNKNOWN` metrikler `unknownMetrics`, `NOT_APPLICABLE` metrikler `notApplicableMetrics`, hesaplanan metrikler `availableMetrics` listesine yazılır.

Varlık türü ayrımı sabittir:

- `NETWORK_ASSET`: arz/piyasa değeri/FDV/enflasyon + ağ kullanımı/işlem hacmi + NVT/MVRV. TVL, protokol ücretleri/gelir ve token unlock `NOT_APPLICABLE`.
- `DEFI_PROTOCOL`: arz/piyasa değeri/FDV/enflasyon + token unlock + TVL/protokol ücretleri/gelir. Ağ işlem hacmi, NVT, MVRV `NOT_APPLICABLE`.
- `OTHER_TOKEN`: arz/piyasa değeri/FDV/enflasyon + token unlock. Ağ işlem hacmi, NVT/MVRV, TVL ve protokol ücretleri/gelir `NOT_APPLICABLE`.

## Varlık, ağ ve kontrat kimliği

Girdi `asset` nesnesi `assetId`, `assetType`, `networkId` ve gerektiğinde `contractAddress` taşır:

- `assetId` zorunludur; kök `assetId` ve `K.assetId` ile eşleşmelidir. Her gözlem `assetId` alanı da kök varlıkla aynı olmalıdır.
- `networkId` her varlık türünde zorunludur.
- `DEFI_PROTOCOL` ve `OTHER_TOKEN` için `contractAddress` zorunludur (`contract_identity_missing`).
- `NETWORK_ASSET` için yerel varlığın token kontratı yoktur; `contractAddress` verilirse `contract_identity_invalid` ile `ABSTAIN` olur.

## Kanıt sözleşmesi

```json
{
  "scope": { "experimentId": "c6-1-exp", "collectionPeriod": "period-a", "observationSetId": "obs-set-a" },
  "cutoff": 1790000120000,
  "scanTime": 1790000000000,
  "decisionTime": 1790000060000,
  "K": { "experimentId": "c6-1-exp", "scanTime": 1790000000000, "assetId": "bitcoin", "scanKey": "c6-1-exp:1790000000000" },
  "assetId": "bitcoin",
  "asset": { "assetId": "bitcoin", "assetType": "NETWORK_ASSET", "networkId": "bitcoin-mainnet", "contractAddress": null },
  "synthetic": false,
  "periods": {
    "inflation-365d": { "startTime": 0, "endTime": 0, "label": "trailing_365d" },
    "volume-24h": { "startTime": 0, "endTime": 0, "label": "daily" }
  },
  "observations": [
    {
      "metricId": "priceUsd",
      "assetId": "bitcoin",
      "value": "50000",
      "unit": "USD",
      "currency": "USD",
      "formulaId": "priceUsd-source-report-v1",
      "periodId": "point_in_time",
      "source": "binance-public-api",
      "version": "2027-01",
      "synthetic": false,
      "eventTime": 0,
      "asOf": 0,
      "publishedAt": 0,
      "availableAt": 0,
      "retrievedAt": 0,
      "revisionId": "r1",
      "revisionHistory": [
        { "revisionId": "r1", "value": "50000", "publishedAt": 0, "availableAt": 0 }
      ]
    }
  ]
}
```

Her gözlem şu alanları taşımak zorundadır: `metricId`, `assetId`, `value`, `unit`, `currency`, `formulaId`, `periodId`, `source`, `version`, `synthetic`, `eventTime`, `asOf`, `publishedAt`, `availableAt`, `retrievedAt`, `revisionId`, `revisionHistory`.

- `unit`, `currency` ve `formulaId` sabit metrik tanımıyla birebir eşleşmezse `unit_mismatch`, `currency_mismatch`, `formula_mismatch` oluşur.
- `periods` sözlüğü adlandırılmış dönem tanımlarını taşır (`periodId` → `startTime`, `endTime`, `label`). Dönem `startTime < endTime` ve `label` zorunludur; tanım yoksa `period_definition_missing`, dönem yanlışsa `period_time_order_invalid` / `period_label_missing` oluşur.
- `periodKind` eşleşmesi: `point_in_time` gözlemler `periodId = "point_in_time"` kullanır; `window_start` gözlemlerde `asOf = period.startTime`, `window_end` gözlemlerde `asOf = period.endTime`, `interval` gözlemlerde `asOf = period.endTime`, `scheduled_interval` (planlı kilit açma) gözlemlerde `asOf = period.startTime`. Uyuşmazlıklar `window_start_asof_mismatch`, `window_end_asof_mismatch`, `interval_asof_mismatch`, `scheduled_window_asof_mismatch`, `period_mismatch` ile `ABSTAIN` olur.
- Planlı kilit açma penceresi karar anından sonraki tarihleri kapsayabilir (takvim geleceğe bakar). Bu durumda bile gözlemin `asOf`, `publishedAt`, `availableAt` ve `retrievedAt` zamanları karar anından sonra olamaz; geçmiş dönem hacim/arz pencereleri ise `asOf = period.endTime` kuralı ve `asOf <= decisionTime` kontrolüyle gelecek veriyi reddeder.
- Aynı `metricId` iki kez verilirse `duplicate_metric_observation`; tanınmayan metrik `unknown_metric`; varlık türüne uygulanamayan gözlem `metric_not_applicable_for_asset_type` ile `ABSTAIN` olur.
- Boş `observations` listesi `observations_missing` ile `ABSTAIN` olur.

## Zaman kuralları ve gerçek edinim zamanı

- `K` alanları (`experimentId`, `scanTime`, `assetId`, `scanKey = "experimentId:scanTime"`) kök girdi ve `scope` ile eşleşir; uyuşmazlıklar `k_*` nedenleriyle `ABSTAIN` olur.
- `scanTime <= decisionTime <= cutoff` zorunludur (`scan_time_after_decision`, `decision_after_cutoff`).
- Her gözlemde zaman sırası: `eventTime <= asOf <= publishedAt <= availableAt <= retrievedAt`. İhlal `time_order_invalid` üretir.
- Tüm zaman alanları `decisionTime` değerinden küçük veya eşit olmalıdır:
  - `asOf > decisionTime` → `asof_after_decision`
  - `publishedAt > decisionTime` → `published_after_decision`
  - `availableAt > decisionTime` → `future_evidence`
  - `retrievedAt > decisionTime` → `acquisition_after_decision`
  - herhangi biri `cutoff` sonrasındaysa → `after_cutoff`
- `retrievedAt` gerçek çevrimdışı edinim zamanıdır ve zorunludur; eksaksa `retrieved_at_missing`. `publishedAt` ve `availableAt` da zorunludur (`published_at_missing`, `available_at_missing`, `event_time_missing`, `asof_missing`).
- Kök `synthetic` açıkça `false` olmalıdır; `true` ise `synthetic_input`, eksik/geçersizse `synthetic_flag_missing` / `synthetic_flag_invalid`. Gözlem düzeyinde `synthetic = true` ise `synthetic_observation` ile `ABSTAIN` olur.

## Revizyon geçmişi ve zaman sızıntısı

Her gözlem `revisionId` ve `revisionHistory` taşır. Geçmiş kayıtları `{ revisionId, value, publishedAt, availableAt }` içerir.

- `revisionId` yoksa `revision_id_missing`; geçmiş yoksa veya boşsa `revision_history_missing`.
- Geçmişte her kayıt için `revisionId`, sayısal `value`, `publishedAt`, `availableAt` zorunludur ve `publishedAt <= availableAt` olmalıdır (`revision_invalid`, `revision_time_order_invalid`).
- Aynı `revisionId` tekrar ederse `duplicate_revision_id`.
- Geçerli `revisionId` geçmişte yoksa `revision_not_in_history`.
- Gözlemin `value` değeri geçmişteki aynı `revisionId` değeriyle eşleşmezse `revision_value_mismatch`; gözlemin `publishedAt`/`availableAt` damgası geçmiş kaydıyla eşleşmezse `revision_stamp_mismatch`.
- Karar anında (`publishedAt <= decisionTime` ve `availableAt <= decisionTime`) geçerli olan en son revizyon seçilir. Aynı anda farklı değerler varsa `conflicting_revisions`.
- Geçerli `revisionId` karar anındaki en son revizyon değilse:
  - geçerli revizyon karar anından sonra yayınlandıysa `future_evidence` / `published_after_decision` / `acquisition_after_decision` ve `superseded_revision_used` oluşur; sonradan revize edilmiş değer karar anında biliniyormuş gibi kabul edilmez.
  - daha yeni bir revizyon karar anında biliniyorken eski revizyon kullanılmışsa `superseded_revision_used` ile `ABSTAIN` olur.
- Karar anından sonra yayınlanacak revizyonlar geçmişte bulunabilir; bunlar kullanılmaz, `ignoredFutureRevisions` alanında kaydedilir ve karar anındaki seçim değişmez.
- Karar anında kullanılabilir hiç revizyon yoksa `no_revision_available_at_decision`.

## Kaynak adayları — devreye alınmış DEĞİL

`C6_1_SOURCE_CANDIDATES` ücretsiz kaynak ADAYLARINI tanımlar. Hiçbiri bu modülde devreye alınmamıştır; tümü `deploymentStatus = "CANDIDATE_NOT_DEPLOYED"` ve `licenseStatus = "UNVERIFIED_CANDIDATE"` taşır, `networkCallsInThisModule = false`, `requiresAccessVerification = true`, `requiresLicenseVerification = true` değerlerine sahiptir. `C6_1_PROTOCOL.sourcePolicy.deployedSources = []`, `networkCallsAllowed = false`, `paidApisAllowed = false`, `privateKeysAllowed = false`, `liveDataConnectionAllowed = false`.

| Aday kaynak | Amaçlanan metrikler | Doğrulanması gerekenler |
| --- | --- | --- |
| `binance-public-api` | `priceUsd`, `circulatingSupply`, `totalSupply`, `maxSupply` | Public uç nokta erişimi, hız sınırı, veri kullanım koşulları/lisansı, sürüm takibi |
| `official-network-open-data` | `circulatingSupply`, `totalSupply`, `maxSupply`, `circulatingSupplyStart`, `circulatingSupplyEnd`, `transactionVolumeUsd`, `realizedCapUsd` | Resmi açık kaynak/ağ verisinin çalıştırma ve anlık görüntü koşulları, lisans, sürüm |
| `defillama-public-api` | `tvlUsd`, `protocolFeesUsd`, `protocolRevenueUsd` | API erişim politikası, veri lisansı, sürüm ve revizyon davranışı |
| `official-project-disclosure` | `unlockAmountNextWindow` | Resmi proje/ihraççı açıklamasının doğruluğu ve kullanım izni |

Kurallar:

- Gözlem kaynağı bu listede yoksa `source_not_registered`; `version` boşsa `source_version_missing`; kaynağın aday metrik listesi gözlemlenen metriği kapsamıyorsa `source_not_applicable_for_metric` ile `ABSTAIN` olur.
- Kaynak kanıtı yalnız çevrimdışı sağlanan damga ve değerlerle denetlenir; modül hiçbir ağ çağrısı yapmaz, API anahtarı veya özel anahtar kabul etmez.
- Çıktıdaki `sources` listesi kullanılan aday kaynakları `deploymentStatus`, `licenseStatus`, `networkCallsInThisModule=false` alanlarıyla özetler. `sourcesDeployed=false`, `networkUsed=false`, `liveConnection=false`, `paidServiceUsed=false` her zaman döner.
- Erişim ve lisans doğrulaması yapılmadan hiçbir aday "devreye alınmış kaynak" olarak gösterilmez veya kullanılmaz.

## Çağıran beyanları ve hash bütünlüğü

- Kök girdide `verified`, `hash`, `canonicalHash`, `evidenceHash`, `status`, `decision`, `metrics`, `result`, `signal`, `recommendation` gibi alanlar varsa yalnız `ignoredCallerClaims` listesine kaydedilir; `callerClaimsTrusted=false` döner ve karar üzerinde etkisi yoktur. Hash veya `verified` beyanı tek başına kaynak kanıtı değildir.
- Rapor kendi `evidenceHash` değerini normalize edilmiş kanıt alt kümesinden (gözlemler `metricId` sırasına göre sıralanır, dönemler ve kimlik bilgileri dahil), kendi `canonicalHash` değerini `evidenceHash` dahil rapor gövdesinden sabit sıralı JSON ile SHA-256 üzerinden hesaplar.
- `verifyC6_1CanonicalHash(report)` kanonik hash'i yeniden hesaplayıp doğrular. Kanıt veya rapor alanı değişirse hash değişir; boş veya uyuşmayan hash `false` döner.
- Aynı içerik farklı gözlem sırasıyla verildiğinde `evidenceHash` ve `canonicalHash` aynı kalır (deterministik).

## Sonuç ve kararlar

- `status = "OK"`, `decision = "RESEARCH_FUNDAMENTALS_OK"`, `researchLabel = "RESEARCH_FUNDAMENTALS_VERIFIED_NO_SIGNAL"`: kanıt yapısal olarak doğrulandı. Metrikler doğrulanmış/`UNKNOWN`/`NOT_APPLICABLE` olarak ayrı raporlanır; eksik uygulanabilir metrik `UNKNOWN` olarak kalır ve `unknownMetrics` içinde listelenir.
- `status = "ABSTAIN"`, `decision = "ABSTAIN"`, `researchLabel = "ABSTAIN_EVIDENCE_NOT_VERIFIED"`: herhangi bir neden (`reasons`) oluştu; `metrics = null`, metrik listeleri boştur.
- Her iki durumda da `tradingSignal = null`, `producesTradingSignal = false`, `profitabilityClaim = false`, `weightChange = false`, `order = null`, `canTrade = false` döner. Metrik ve kanıt hazır olsa bile al/sat sinyali, kârlılık iddiası, ağırlık veya portföy değişikliği üretilmez.
- Rapor `deepFreeze` edilir.

## Testler

`tests/analysis-c6-1-token-fundamentals.test.cjs` 17 deterministik test içerir:

- Protokol/metrik/source adayı sabitleri, formül, birim, uygunluk matrisi ve devreye alınmamış kaynak adayları.
- BTC/ağ varlığı, DeFi protokolü ve diğer token için metrik hesapları, `N/A` ve `UNKNOWN` ayrımı, sıfır uydurmama.
- Birim/para birimi/formül uyuşmazlığı, türetilmiş gözlem reddi, uygulanamaz metrik reddi.
- Dönem tanımı/sırası/bağlama hataları.
- Varlık/ağ/kontrat kimliği ve `K` bağlama kontrolleri.
- `scanTime`/`decisionTime`/`cutoff`, gelecek `availableAt`, `retrievedAt`, `publishedAt`, `asOf`, zaman sırası ve `retrievedAt` zorunluluğu.
- Revizyon: karar sonrası revizyonun yok sayılması, karar sonrası revizyonun kullanılması, eski revizyon kullanımı, değer/damga uyuşmazlığı, eksik/tekrar/çakışan revizyon.
- Bilinmeyen kaynak, eksik sürüm, kaynağın metriği kapsamaması, sentetik gözlem/kök, ağ/ücretli/devreye alınmış kaynak beyanı, API anahtarı.
- Çağıran `verified`/hash/status beyanlarına güvenilmeme, sinyal/ağırlık/kârlılık bayraklarının reddi.
- Yasak override'lar, eksik/tekrar gözlemler.
- Deterministik hash, kanıt değişince hash değişimi ve kanonik hash doğrulaması.
- Sıfır payda ve eksik girdilerde `UNKNOWN`/`null` (sıfır veya sonsuz üretilmez).
