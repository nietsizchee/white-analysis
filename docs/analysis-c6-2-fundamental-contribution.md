# AKELMA C6.2 — temel göstergelerin bağımsız tahmin katkısı

`server/analysis-c6-2-fundamental-contribution.mjs` çevrimdışı, deterministik ve salt araştırma modülüdür. C6.1 temel veri registry'sini/kanıtını ham girdiden yeniden üretip doğrular ve doğrulanmış C1.2/B4.2-B4.5 teknik panel satırları ile olgunlaşmış 4h sonuçlarını aynı eşleşmiş örneklemde birleştirir. Donmuş teknik-only baseline ile teknik+temel adayını karşılaştırır. Gerçek emir, sinyal, kazanan/promosyon, ağırlık/portföy değişikliği, canlı ağ, ücretli API, özel anahtar, D1 yazımı, Testnet, deploy, canlı site veya C7.1 yoktur.

## Sabit protokol

`C6_2_PROTOCOL` ve `C6_2_PROTOCOL_HASH` sabittir:

- `horizonHours = 4`, `purgeMaxHorizonHours = 24`, `embargoMs = 5 dk`, `purgeGapMs = 24h + 5dk`: olgunlaşmış 4h hedef ve purge/embargo kuralı.
- `candidateFeatures = ["marketCapUsd", "supplyInflation"]` (`candidateFeaturesFixed = true`): önceden sabit temel özellik seti. Çağıran bu seti, modeli, eşiği veya tohumu override edemez (`forbiddenOverrides` → `rule_override_forbidden`).
- `baselineModel`: `frozen_m1_score_buckets`. Donmuş teknik-only baseline; skor kovaları `[0,70)`, `[70,80)`, `[80,90)`, `[90,100]` ve sabit shrinkage `kappa = 10`, Jeffreys `p0 = (w+0.5)/(n+1)`, `p_bucket = (w_b + kappa*p0)/(n_b + kappa)`.
- `candidateModel`: `frozen_technical_baseline_plus_logistic_fundamentals`. Baseline olasılığının logit'i üzerine sabit temel özelliklerin train-only robust normalizasyonu ve ridge lojistik düzeltmesi: `p = sigmoid(logit(clamp(p_baseline)) + sum(beta_i * z_i))`, `l2 = 0.001`, sabit Newton/IRLS (en fazla 25 iterasyon, deterministik adım kontrolü). Hiçbir model üretime alınmaz; her fold modeli `frozen = true` ve `modelHash` taşır.
- `thresholds`: `alpha = 0.05`; etki eşiği `brier = 0.002`, `logLoss = 0.002`; negatif fark (`candidate - baseline`) iyileşme yönüdür; çoklu test Holm ve Bonferroni ile `metrik x ağırlıklandırma x blok uzunluğu` ailesine uygulanır.
- `bootstrap`: `seeded_moving_block_bootstrap`, `iterations = 300`, `seed = 42`, `minValidReplicas = 100`, blok uzunlukları `L = 1` ve `2L = 2`, sabit `blockHours = 25` UTC blokları. Merkezlenmiş null tek yönlü alt kuyruk p-değeri: `p = (1 + count((replica - observed) <= observed)) / (validReplicas + 1)`.
- `minimums`: `minMatchedTrainRows = 6`, `minMatchedEvalRows = 6`, `minFoldTrainRows = 4`, `minFoldEvalRows = 4`, `minTrainScans = 2`, `minEvalScans = 2`, `minEvalTimeBlocks = 2`, `minClassCount = 1`.
- `outputPolicy`: `order = null`, `canTrade = false`, `tradingSignal = null`, `winner = null`, `promotion = false`, `weightChange = false`, `independentTestConfirmed = false`, `contributionClaimAllowed = false`, `correlationIsCausation = false`.
- `holdoutPolicy`: `locked = true`, `readable = false`, `usedForTraining = false`, `usedForEvaluation = false`, `exposed = false`.

## Girdi sözleşmesi

```json
{
  "scope": { "experimentId": "...", "collectionPeriod": "...", "scoreDefinitionId": "..." },
  "cutoff": 0,
  "scanTime": 0,
  "decisionTime": 0,
  "synthetic": false,
  "identityMap": {
    "bitcoin": { "assetId": "bitcoin", "symbol": "BTCUSDT", "networkId": "bitcoin-mainnet", "contractAddress": null }
  },
  "technical": {
    "boundaries": { "trainStartAt": 0, "validationStartAt": 0, "testStartAt": 0, "holdoutStartAt": 0, "holdoutEndAt": 0 },
    "folds": [{ "id": "f1", "startAt": 0, "endAt": 0 }],
    "rows": [ /* C1.2/B4.2-B4.5 pooled panel satırları */ ]
  },
  "fundamentals": [
    { "rawInput": { /* C6.1 ham kanıt girdisi */ }, "report": { /* donmuş C6.1 raporu */ } }
  ]
}
```

- `scope` üç alanıyla (`experimentId`, `collectionPeriod`, `scoreDefinitionId`), `cutoff`, `scanTime` ve `decisionTime` zorunludur; `scanTime <= decisionTime <= cutoff` olmalıdır (`scan_time_after_decision`, `decision_after_cutoff`).
- `synthetic` açıkça `false` olmalıdır; `true` sentetik kanıttır ve `synthetic_evidence` ile reddedilir.
- Kök `verified`, `hash`, `canonicalHash`, `evidenceHash`, `status`, `decision`, `results`, `metrics` gibi çağıran beyanları yalnız `ignoredCallerClaims` listesine kaydedilir; `callerClaimsTrusted = false` döner ve karar üzerinde etkisi yoktur.
- Kök `canTrade`, `tradingSignal`, `order`, `winner`, `promotion`, `weightChange`, `weights` gibi çıktı iddiaları, ağ/ücretli hizmet/devreye alınmış kaynak bayrakları ve API/özel anahtar alanları `ABSTAIN` üretir.

## Kimlik eşlemesi: assetId/network/contract ↔ USDT spot symbol

- `identityMap` zorunludur; her girdi `assetId`, `symbol`, `networkId` ve `contractAddress` taşır.
- `symbol` büyük harf USDT spot sembolü olmalıdır (`^[A-Z0-9]{2,15}USDT$`); değilse `symbol_not_usdt_spot`. Aynı sembol iki farklı `assetId`'ye veya aynı `assetId` iki kez eşlenemez (`duplicate_symbol_mapping`, `duplicate_asset_mapping`).
- Her C6.1 raporunun `assetId`, `assetType`, `networkId` ve `contractAddress` değerleri eşlemeyle birebir eşleşmelidir (`identity_mapping_missing`, `identity_network_mismatch`, `identity_contract_mismatch`).
- Eşleşmeyen semboller `unmappedSymbolRows` olarak sayılır ve matched cohort dışında kalır; pooled K = `(experimentId, scanTime, symbol)` eşleşmesi bu açık eşleme üzerinden kurulur.
- C6.1 `scope.experimentId` ve `collectionPeriod` kök kapsamla aynı olmalıdır (`fundamental_scope_mismatch`); `K` alanları (`experimentId`, `scanTime`, `assetId`) C6.1 raporu ve kök kapsamla uyumlu olmalıdır (`fundamental_k_mismatch`).

## C6.1 kanıtının yeniden üretimi

Her `fundamentals` girdisi için:

1. Ham `rawInput`, `evaluateC6_1TokenFundamentals` ile yeniden hesaplanır; sonuç `OK` değilse `fundamental_input_invalid` ile `ABSTAIN` olur. Bu, farklı birim/dönem, eksik/uyuşmaz kanıt, gelecek bilgisi, sonradan revize edilmiş değeri karar anında kullanma ve sentetik gözlem dâhil C6.1 kurallarını yeniden uygular.
2. Donmuş raporun `version` ve `protocolHash` değerleri C6.1 sabitleriyle eşleşmeli (`fundamental_protocol_mismatch`); raporun kendi `canonicalHash` değeri içeriğinden yeniden hesaplanmalı (`fundamental_report_hash_mismatch`); ardından donmuş `canonicalHash`/`evidenceHash` ham kanıttan yeniden üretilen değerlerle eşleşmelidir (`fundamental_recomputation_mismatch`). Böylece çağıranın kendi hesapladığı hash veya `verified` beyanı tek başına kabul edilmez; tahrif edilmiş rapor kendi hash'lerini yeniden hesaplasa bile yakalanır.
3. Donmuş rapor `status = "OK"`, `decision = "RESEARCH_FUNDAMENTALS_OK"` taşımalı; `canTrade=false`, `order=null`, `tradingSignal=null`, `profitabilityClaim=false`, `weightChange=false`, `sourcesDeployed=false`, `networkUsed=false`, `liveConnection=false` güvenlik bayrakları doğrulanır (`fundamental_safety_violation`).
4. `synthetic=false` hem ham girdide hem donmuş raporda zorunludur.
5. Kök karar/zaman sınırı: raporun `scanTime`/`decisionTime` değeri kök `decisionTime` sonrasında olamaz (`future_evidence_after_decision`); C6.1 `cutoff` kök `cutoff` sonrasında olamaz (`fundamental_cutoff_after_protocol_cutoff`).
6. Türetilmiş FDV gibi formül tanımları ve kaynak eşdeğerliği C6.1 tarafından korunur; C6.2 özellik değerlerini yalnız yeniden üretilen C6.1 raporunun metriklerinden alır. Aynı `(symbol, scanTime)` için çelişkili kanıt `conflicting_fundamental_evidence`, birebir aynı tekrar `duplicateEntries` olarak raporlanır.

## Teknik panel doğrulaması ve olgunlaşmış 4h sonuçları

`technical.rows` satırları C1.2/B4.2-B4.5 pooled panel sözleşmesini izler:

- `K = [experimentId, scanTime, symbol]`; `K[0]` kök `experimentId` ile eşleşir; `symbol` USDT spot sembolüdür.
- `decisionTime`, `endAt`, `availableAt` zorunlu UTC ms zamanlardır. `endAt = ceil((decisionTime + 4h) / 5dk) * 5dk` olmalıdır (`technical_target_end_conflict`); `targetTime` verilmişse aynı hedefle eşleşir (`technical_target_time_conflict`); `availableAt >= endAt` (`technical_access_before_target_close`).
- Tüm zamanlar `cutoff` ve kök `decisionTime` değerlerinden küçük veya eşit olmalıdır (`future_evidence_after_cutoff`, `future_evidence_after_decision`).
- `collectionPeriod` kök kapsamla, `scoreDefinitionId` kök kapsamla eşleşir; eksik/uyuşmaz kanıt reddedilir.
- `conflict !== true`, `validOutcome === true`, `featureValid === true`, `paired === true`; `G` ve `Y` tutarlıdır (`Y === (G > 0)`, `conflicting_g_y`), `zero` bayrağı `G = 0` ile çelişmez.
- `features.score` 0..100 aralığında sonlu değerdir (`score_control_evidence_missing`).
- Aynı `K` için birebir aynı satır `duplicateRows`; farklı içerik `conflicting_k` ile `ABSTAIN` olur.
- Bölünmeler önceden sabit `technical.boundaries` ile `decisionTime` üzerinden hesaplanır (B4.4a): `train`, `validation`, `test`, `holdout`. Satırın beyan ettiği `split` hesaplananla çelişirse `split_conflict`. Aynı `scanTime` grubu hem train hem validation'da olamaz (`scan_group_split`).
- `technical.folds` önceden sabittir; kronolojik, çakışmasız ve `[validationStartAt, testStartAt]` içinde olmalıdır (`folds_missing`, `folds_overlap`, `fold_outside_validation`).

### Holdout ve test kilidi

- Holdout ve test satırları **hiçbir özellik, `G` veya `Y` değeri okunmadan** atlanır; yalnız sayım ve zaman hash'i raporlanır (`holdout.locked = true`, `used = false`, `exposeRecords = false`, `exposeLabels = false`, `exposeFeatureValues = false`; `test.locked = true`, `used = false`).
- Holdout/test içeriği, sembol veya özellik değerleri çıktıda yer almaz. `holdout`/`test` bölümleri eğitim veya değerlendirmede kullanılmaz; test verisi fit, eşik veya normalizasyona girmez.

## Matched panel

- Her teknik satır `(symbol, scanTime)` anahtarıyla doğrulanmış C6.1 raporuyla eşleştirilir. Zaman uyuşmazlığı (`fundamental.decisionTime !== row.decisionTime`) `fundamental_time_mismatch` ile `ABSTAIN` olur.
- Aday özellik seti sabit iki ortak metrikten oluşur: `marketCapUsd` ve `supplyInflation` (her varlık türünde uygulanabilir). Her özellik C6.1 raporundan `AVAILABLE`, `NOT_APPLICABLE` (N/A) veya `UNKNOWN` durumundadır:
  - `NOT_APPLICABLE` → `excludedNaFeatureRows` ve `byAssetType[type].naExcluded`.
  - `UNKNOWN` veya sayısal değil → `excludedUnknownFeatureRows` ve `byAssetType[type].unknownExcluded`.
  - Teknik satırın karşılık gelen temel kanıtı yoksa → `missingFundamentalRows`.
- N/A, bilinmeyen ve eksik satırlar ayrı sayılır; hiçbir değer sıfırla doldurulmaz. Yalnız tüm aday özellikleri `AVAILABLE` olan satırlar matched cohort'a girer; baseline ve aday aynı matched örneklem üzerinde değerlendirilir.
- `fundamentals.featureStatusSummary` her C6.1 metriği için `available`, `unknown`, `notApplicable` sayılarını ayrı raporlar. `byAssetType` varlık türüne göre eşleşen/elenen satır sayılarını verir. `coverage` matched/missing/N-A/unknown oranlarını özetler.

## Kronolojik purged walk-forward ve model

Her fold için:

- Eval satırları: matched validation satırlarından `scanTime` fold penceresinde (`fold.startAt <= scanTime < fold.endAt`) olanlar.
- Train satırları: matched train satırlarından aynı scan grubunu paylaşmayan ve gerçek zaman kanıtıyla purge edilen satırlar:
  - `decisionTime < fold.startAt - (24h + 5dk)`
  - `endAt < fold.startAt`
  - `availableAt < fold.startAt`
  - `scanTime < fold.startAt`
- Aynı scan grubu train/eval arasında bölünmez. Test/holdout eğitime girmez.
- Yeterli satır/scan/blok yoksa `insufficient_fold_train_rows`, `insufficient_fold_eval_rows`, `insufficient_fold_train_scans`, `insufficient_fold_eval_scans`, `insufficient_fold_eval_time_blocks`, `insufficient_matched_train_rows`, `insufficient_matched_eval_rows` ile `ABSTAIN` olur.
- Train veya eval tek sınıflıysa `single_class_train`, `single_class_eval` ile `ABSTAIN` olur.
- **Train-only dönüşüm**: her fold'da her aday özellik için yalnız train satırlarından:
  - `medyan = median(train)`, `IQR = q75(train) - q25(train)` (doğrusal interpolasyonlu çeyreklik).
  - `IQR > 0` ise `scale = IQR` (`median_iqr`), değilse `SD(train) > 0` ise `scale = SD(train)` (`median_sd_fallback`), ikisi de sıfırsa `constant_feature:<id>` ile `ABSTAIN`.
  - `z = (x - medyan) / scale`; eval verisi medyan/ölçek/katsayıları etkilemez.
- Baseline her fold train'den `fitFrozenBaseline` ile donmuş M1 skor kovası modeli üretir; aday `fitCandidateLogistic` ile aynı train'de offset `logit(clamp(p_baseline))` üzerine ridge lojistik katsayılarını fit eder. Fold raporu `normalization`, `beta`, iterasyon ve `modelHash` alanlarını açıkça taşır.

## Kayıp farkı, bootstrap, Holm/Bonferroni ve net sonuç

- Brier: `(p - Y)^2`; log-loss: `epsilon = 1e-6` kırpma ile `-[Y*ln(p) + (1-Y)*ln(1-p)]`.
- Fark her zaman `candidate - baseline`; negatif değer iyileşme yönüdür. `improvement = difference < 0`; `meetsEffectThreshold` yalnız `difference < -effectThreshold[metric]` ise true olur.
- Ağırlıklandırmalar: `scanEqual` (her scan'de model ve baseline kayıp farkı ortalanır, scan'ler eşit ağırlıklıdır; birincil) ve `record` (satır başına ortalama; duyarlılık).
- Sabit UTC blokları (`blockHours = 25`): blok indeksi `floor(decisionTime / (25*3600000))`; boş bloklar zaman çizelgesinde tutulur.
- Seed'li moving-block bootstrap `L = 1` ve `2L = 2` blok uzunlukları için ayrı çalışır; geçerli replica `< 100` ise `insufficient_bootstrap_replicas` ile `ABSTAIN`.
- Test ailesi: 2 metrik × 2 ağırlıklandırma × 2 blok uzunluğu = 8 test. `pValueHolm` ve `pValueBonferroni` tüm aileye uygulanır; `significant` yalnız etki eşiği + Holm + Bonferroni şartıyla true olur. `significant` istatistiksel betimsel bir sonuçtur; bağımsız doğrulama, katkı iddiası veya promosyon değildir.
- **Bağımsız test doğrulaması yoktur**: holdout/test kilitli olduğu için `independentTestConfirmed = false`, `contributionClaimAllowed = false`, `validationOnly = true`, her testte `statisticalOnly = true`, `independentlyConfirmed = false`, `promotionEligible = false` döner. Bağımsız testte doğrulanmamış katkı başarı sayılmaz.
- Korelasyon nedensellik değildir: `correlationNotCausation = true`, `causalClaim = false`.
- **Doğrulanmış maliyetli net sonuç** brüt birincil sonuçtan ayrıdır: yalnız tüm eval satırları `netVerified === true`, `netCostVerified === true` ve boolean `netY` taşıyorsa `netOutcome.status = "OK"` ile ayrı raporlanır; `usedForPrimary = false`, `separateFromGross = true`. Eksik/doğrulanmamış net durumda `netOutcome.status = "ABSTAIN"`, `value = null`; doğrulanmamış net satırlar birincil sonuca karıştırılmaz.

## Çıktı

`version`, `schemaVersion`, `protocolHash`, `scope`, `cutoff`, `scanTime`, `decisionTime`, `synthetic`, `status` (`OK`/`ABSTAIN`), `decision`, `researchLabel`, `reasons`/`issues`, `callerClaimsTrusted`, `ignoredCallerClaims`, `identityMap`, `fundamentals` (doğrulanmış rapor özetleri ve özellik durum özeti), `technical` (sınırlar, sayımlar, kilitli holdout/test, önceden sabit fold'lar), `matchedPanel`, `coverage`, `folds`, `results` (test ailesi, birincil ve 2L duyarlılık), `netOutcome`, `correlationNotCausation`, `causalClaim`, `independentTestConfirmed`, `contributionClaimAllowed`, `validationOnly`, `note`, sinyal/emir/promosyon/ağırlık alanları (`tradingSignal=null`, `order=null`, `canTrade=false`, `winner=null`, `promotion=false`, `weightChange=false`), `safety`, `evidenceHash`, `canonicalHash`.

- `OK`: `RESEARCH_FUNDAMENTAL_CONTRIBUTION_OK`, `researchLabel = "RESEARCH_ONLY_VALIDATION_NOT_INDEPENDENTLY_CONFIRMED"`.
- `ABSTAIN`: `metrics`/`folds`/`results`/`coverage` `null`, nedenler `reasons` içinde.
- `verifyC6_2CanonicalHash(report)` kanonik hash'i doğrular. `evidenceHash` normalize edilmiş kimlik eşlemesi, teknik satırlar (K sırasına göre) ve temel girdi/rapor hash'lerinden; `canonicalHash` raporun tamamından sabit sıralı JSON ile SHA-256 üzerinden hesaplanır. Aynı içerik farklı girdi sırasıyla aynı hash'leri üretir.
- Rapor `deepFreeze` edilir.

## Testler

`tests/analysis-c6-2-fundamental-contribution.test.cjs` 12 deterministik test içerir:

- Pozitif kontrol: temel adayın doğrulanmış validation kayıp farkı negatif; fold/purge/normalizasyon/bootstrap/Holm/Bonferroni yapısı; holdout/test içeriğinin çıktıda bulunmaması; N/A ve UNKNOWN ayrımı.
- Hash doğrulaması ve girdi sırasından bağımsız determinizm.
- Negatif/null kontrol: gürültü göstergeleri anlamlı ilan edilmez.
- Eksik temel kanıt ve UNKNOWN özellik satırlarının matched cohort dışında ayrı sayılması.
- Düşük örneklem ve tek sınıf → ABSTAIN.
- Açık assetId/network/contract ↔ USDT spot symbol eşlemesi ve hata durumları.
- Tahrif edilmiş donmuş C6.1 raporunun ham kanıttan yeniden üretimle yakalanması (kendi hash'i yeniden hesaplansa bile).
- Gelecek/revizyon sızıntısı, farklı birim/dönem, sentetik veri ve protokol override reddi.
- Doğrulanmış maliyetli net sonucun birincil brüt sonuçtan ayrı tutulması; doğrulanmamış net sonuçta ABSTAIN.
- Gelecek teknik satır, cutoff ihlali ve aynı scan grubunun train/validation'a bölünmesi reddi.
- Çağıran `verified`/hash/status beyanlarına güvenilmeme, sinyal/promosyon/ağırlık/holdout/ağ/anahtar iddialarının reddi.
- Sabit protokol sabitleri ve güvenlik bayrakları.
