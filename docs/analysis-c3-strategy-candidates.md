# C3.3 bilimsel aday strateji değerlendirmesi

`server/analysis-c3-strategy-candidates.mjs`, C3.1'in dondurulmuş 10 hipotezini ve C3.2'nin eşit sermayeli replay çıktısını bağlayan çevrimdışı, deterministik ve salt araştırma karar katmanıdır. C3.2 raporunu ham doğrulama girdisinden **yeniden üretir**, zincir kimliklerini bağımsız olarak doğrular ve her hipotez için yalnız üç bilimsel durumdan birini verir: `RESEARCH_CANDIDATE`, `INSUFFICIENT_EVIDENCE`/`ABSTAIN` veya `REJECTED`. Canlı terfi, strateji seçimi, kazanan ilanı, ağırlık/eşik değişikliği, işlem emri veya yatırım tavsiyesi üretmez.

`RESEARCH_CANDIDATE` yalnız "sonraki bağımsız örnek-dışı test için" bir araştırma etiketidir; terfi veya seçim değildir (`nextStep = independent_out_of_sample_test_required`, `canPromote = false`).

## Karar protokolü ve sabitler

`C3_3_DECISION_PROTOCOL` ve `C3_3_DECISION_PROTOCOL_HASH` sonuçtan **önce** sabitlenir ve raporda kimliklendirilir; geçmiş sonuçlara göre eşik optimizasyonu yasaktır (`outcomeUseForThresholds = forbidden`, `thresholdsFixedBeforeResult = true`).

- Sermaye ve icra (champion ile eşit): `initialCapitalUsdt = 1000`, `maxOrderNotionalUsdt = 50`, `maxPositions = 20`.
- Örneklem: `minClosedTrades = 10`, `minIndependentScans = 2`, `minIndependentTimeBlocks = 2`.
- Bootstrap: `minValidReplicas = 5000` (C3.2'nin 10000 tekrarının yarısı), `blockLengths = [2, 4]` yani L ve 2L blok duyarlılığı.
- İstatistik: `alpha = 0.05`, `effectThreshold = 0` (kesin iyileşme), yöntemler `holm` ve `bonferroni`, ağırlıklandırmalar `record` ve `scanEqual`.
- Sonuç eşikleri: `minNetExpectancyUsdt = 0` (kesin pozitif), `minProfitFactor = 1.2`, `maxDrawdownPct = 25`.
- Kanıt kalitesi: `maxUnknownEvents = 0`, `minScanCoverageRatio = 0.5`, `minCostPositiveTrades = 1` ve her kapanan işlem için pozitif doğrulanmış komisyon+kayma maliyeti.
- Holdout: `holdoutUse = forbidden`; `purgeGapMs = embargoMs = 24h + 5m`.

Modül `options` parametresini yok sayar. Tüm güvenlik bayrakları sabittir: `canTrade`, `canChangePolicy`, `declaresWinner`, `selectsHypothesis`, `promotesStrategy`, `strategySelection`, `strategyPromotion`, `strategyChange`, `weightChange`, `thresholdChange`, `optimizesStrategy`, `parameterOptimization`, `thresholdOptimization`, `usesFutureData`, `usesHoldoutData`, `usesOutcomeData`, `usesCallerVerifiedFlags`, `fabricatesHistory`, `syntheticTreatedAsReal`, `sendsRealOrders`, `realOrder`, `livePromotion` = `false`; `winner`, `selectedHypothesis`, `threshold`, `parameterProposal`, `recommendation` = `null`; `researchOnly = true`.

## Girdi sözleşmesi

```json
{
  "scope": { "experimentId": "...", "collectionPeriod": "...", "scoreDefinitionId": "..." },
  "cutoff": 1790000000000,
  "synthetic": false,
  "boundaries": { "discoveryStartAt": 0, "discoveryEndAt": 0, "validationStartAt": 0,
                  "validationEndAt": 0, "holdoutStartAt": 0, "holdoutEndAt": 0 },
  "c3_1": { "...": "C3.1 raporu (tam)" },
  "validationRegimeReports": [],
  "validationRegimeInputs": [],
  "events": [],
  "c3_2": { "...": "opsiyonel: doğrulanacak C3.2 raporu beyanı" }
}
```

`c3_2` alanı isteğe bağlıdır. Verilirse yalnız **doğrulanacak bir beyan** olarak ele alınır; yoksa da değerlendirme ham girdiden yeniden üretimle çalışır. `events`, `validationRegimeReports` ve `c3_1` her durumda zorunlu gerçek kanıt kaynağıdır.

## C3.2 raporunun yeniden üretimi

C3.3, C3.2'yi çağıranın verdiği rapora güvenmeden, ham doğrulama girdisiyle `evaluateC3_2` üzerinden yeniden çalıştırır ve şunları karşılaştırır:

- **katalog**: C3.1 şablon kayıt defteri, `hypothesisHash`/`templateHash`, denenen aile defterinin eksiksizliği (`tried_family_incomplete`);
- **protokol**: C3.2 sürümü ve `C3_2_PROTOCOL_HASH` (`c3_2_version_mismatch`, `c3_2_protocol_hash_mismatch`);
- **scope/cutoff/boundary**: girdiyle birebir eşleşme (`c3_2_scope_mismatch`, `c3_2_cutoff_mismatch`, `c3_2_boundary_mismatch`);
- **K/decisionTime**: her gözlemde `K = {experimentId, scanTime, symbol}`, `scanKey`, `scanTime <= entryDecisionTime <= cutoff`, doğrulama penceresi içinde ve holdout dışında (`observation_k_mismatch`, `observation_scan_after_decision`, `observation_decision_after_cutoff`, `observation_outside_validation`);
- **ledger**: 11 bağımsız defterin varlığı ve eşit başlangıç sermayesi (`independent_ledger_count_mismatch`, `equal_capital_not_verified`);
- **karşılaştırma ailesi**: aile boyu 20 (10 hipotez × 2 ağırlıklandırma), `holm` ve `bonferroni`, `alpha = 0.05`, `winner = null`, `selectedHypothesis = null`, `promotion = false`;
- **sınır disiplini**: `holdoutLocked`, `purgeEmbargoPreserved`, `validationOnlyEvaluation`, parametre/eşik optimizasyonu yokluğu.

Herhangi bir uyuşmazlık `ABSTAIN` üretir. C3.2 yeniden üretimi `OK` değilse modül de `c3_2_reproduction_abstain` ile `ABSTAIN` olur; adayların hiçbiri başarı sayılmaz.

## Çağıran beyanı kanıt değildir

Şunlar **tek başına** kanıt sayılmaz ve değerlendirmeyi değiştirmez:

- `status: "OK"`, `verified: true`, `scientificEvidence: true` gibi çağıran bayrakları;
- herhangi bir `hash`/`canonicalHash` beyanı (yalnız yeniden hesaplanan değerle karşılaştırılır);
- "kazanmış olma" iddiası (`winner`, `selectedHypothesis`, `promotion`, `recommendation`);
- `synthetic: false` bayrağı (sentetiklik C3.1/C2.1 zincirinden türetilir).

Verilen `c3_2` beyanı için `canonicalHash`, alanların yeniden hash'lenmesiyle karşılaştırılır; kurcalanmış beyan `c3_2_claim_tampered`, yeniden üretimle uyuşmayan beyan `c3_2_claim_reproduction_mismatch`, kazanan/seçim/terfi iddiası `caller_winner_claim_rejected`, `caller_selection_claim_rejected`, `caller_promotion_claim_rejected` üretir. Ham olay kanıtı yokken yalnız beyanla `OK` alınamaz (`validation_events_missing`).

## Gerçek kaynak ve erişim kanıtı

Her doğrulama olayı için bağımsız olarak denetlenir:

- `scanTime` ve `decisionTime` bulunmalı, `scanTime <= decisionTime` olmalı (`event_time_missing`, `event_scan_time_future`);
- teklif `source` ve `sourceVersion` taşımalı (`quote_source_missing`), `quoteAt <= decisionTime` olmalı (`quote_access_time_invalid`), bid **ve** ask derinliği boş olmamalı (`quote_depth_missing`);
- her gösterge `source`, `sourceVersion`, `eventTime <= asOf <= availableAt <= decisionTime` sağlamalı (`indicator_source_missing`, `indicator_access_time_missing`, `indicator_access_time_invalid`).

Eksik kaynak/erişim kanıtı `ABSTAIN` üretir. Olaylarda holdout penceresine düşen karar anı varsa içerik raporlanmadan `holdout_content_supplied` ile `ABSTAIN` olur; holdout hiç okunmaz.

## Aday kanıtı: metrikler, kapsam, maliyet, unknown

Her hipotez için C3.2 çıktısından şu kanıt paketi kurulur (`evidenceId` ile kimliklendirilir):

- **metrikler**: kapanan işlem, bağımsız scan/blok, net gerçekleşmiş P/L, net getiri %, işlem başına net expectancy, profit factor, kazanma oranı, maksimum drawdown (USDT ve %), toplam/başına maliyet, komisyon, kayma, açık pozisyon;
- **kapsam (coverage)**: `scanCoverageRatio` (işlem gören scan grupları / değerlendirilen scan evreni), `executionCoverageRatio` (kapanan işlem / (kapanan + reddedilen niyet)), reddedilen niyet nedenleri, yok sayılan tekrarlar;
- **unknown**: `unknownEvents` ve `unknownReasons` (eksik/gelecek/eski teklif, eksik derinlik, gelecek gösterge vb.);
- **maliyet geçerliliği**: her kapanan işlem için pozitif komisyon+kayma (`invalid`, `missing`, `positive`, `totalCosts`).

Sıfır veya eksik örneklem, eksik geçmiş depth, sentetik sonuç, geçersiz/sıfır maliyet kanıtı, düşük kapsam veya yetersiz geçerli bootstrap replica **başarı sayılmaz**; bu durumlar `INSUFFICIENT_EVIDENCE` üretir.

## Karar kapıları ve aday durumları

Karar, sabit sırayla değerlendirilen kapılardan oluşur:

1. **kanıt zinciri**: yeniden üretim, kaynak/erişim kanıtı ve gözlem bütünlüğü doğrulanmış olmalı; sentetiklik yok.
2. **örneklem yeterliliği**: `>=10` kapanan işlem, `>=2` bağımsız scan, `>=2` bağımsız zaman bloğu.
3. **icra kanıtı**: `unknownEvents = 0`, bilinmeyen neden yok.
4. **maliyet kanıtı**: her işlemde pozitif doğrulanmış maliyet, toplam maliyet > 0.
5. **kapsam**: `scanCoverageRatio >= 0.5`.
6. **L/2L blok duyarlılığı**: her iki ağırlıklandırmada L ve 2L bootstrap geçerli replica sayısı `>=5000`.
7. **sonuç**: `expectancy > 0`, `realizedNetPnl > 0`, `profitFactor >= 1.2`, `maxDrawdownPct <= 25`.
8. **istatistik**: her iki ağırlıklandırmada Holm **ve** Bonferroni p-değeri `<= alpha`, tek taraflı alt güven sınırları `> 0`, iyileşme koşulu doğru.

Durumlar:

- `RESEARCH_CANDIDATE`: tüm kapılar geçti. Yalnız sonraki bağımsız test içindir; `canPromote`, `canTrade`, `canChangePolicy` = `false`.
- `INSUFFICIENT_EVIDENCE`: kanıt yetersiz (örneklem, kapsam, unknown, maliyet, replica, kanıt zinciri). Başarı değildir, ret de değildir.
- `ABSTAIN`: sentetik sonuç veya doğrulanmamış zincir.
- `REJECTED`: **yalnız yeterli ve temiz kanıtla**, sonuç veya istatistik kapıları geçmediğinde (negatif net beklenti, düşük profit factor, aşırı drawdown, düzeltme sonrası anlamlı iyileşme yok).

Her aday `status`, `evidenceStatus`, `rationale` (gerekçe), `insufficientReasons`, `rejectedReasons`, `metrics`, `coverage`, `costValidity`, `tests` ve `evidenceId` taşır. Rapor düzeyinde `researchCandidates`, `rejected`, `insufficientEvidence`, `abstained` listeleri ve `counts` bulunur; `winner = null`, `selectedCandidate = null`, `promotion = false`, `noWinner = true` sabittir.

## Holdout ve purge/embargo

- Sınırlar kronolojik olmalı; `validationStart - discoveryEnd >= 24h+5m` ve `holdoutStart - validationEnd >= 24h+5m`.
- Değerlendirme yalnız doğrulama penceresindeki karar-anı kanıtıyla yapılır; keşif verisi sonuç üretmez.
- Holdout kilitlidir (`holdoutLocked = true`, `holdoutRead = false`); hiçbir gözlem holdout'ta değildir (`observation_holdout_touched`), holdout içeriği sağlanırsa `holdout_content_supplied` ile `ABSTAIN` olur.
- Geçmiş sonuçlara göre eşik optimizasyonu yoktur; eşikler hash ile sabittir.

## Sentetik kanıt

Sentetik zincirde `synthetic = true`, `scientificEvidence = false`, `evidenceStatus = SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE` olur ve tüm adaylar `ABSTAIN` döner. Sentetik sonuç hiçbir koşulda `RESEARCH_CANDIDATE` veya `REJECTED` olamaz.

## Çıktı ve API

Dışa aktarılanlar: `evaluateC3_3` (takma adlar `buildStrategyCandidates`, `evaluateC3_3StrategyCandidates`, `runC3_3Evaluation`, varsayılan dışa aktarım), `classifyCandidateEvidence` (`classifyCandidates`), `getC3_3DecisionProtocol`, sabitler (`ANALYSIS_C3_3_VERSION`, `ANALYSIS_C3_3_SCHEMA_VERSION`, `ANALYSIS_C3_3_SAFETY`, `C3_3_CANDIDATE_STATUS`, `C3_3_EVIDENCE_STATUS`, `C3_3_EVALUATED_HYPOTHESES`, `C3_3_DECISION_PROTOCOL`, `C3_3_DECISION_PROTOCOL_HASH`).

Çıktı: `version`, `schemaVersion`, `protocolVersion`, `decisionProtocolHash`, `decisionProtocol`, tüm güvenlik bayrakları, `status` (`OK`/`ABSTAIN`), `synthetic`, `scientificEvidence`, `evidenceStatus`, `reasons`, `scope`, `cutoff`, `boundaries`, `confirmations` (yeniden üretim, katalog, protokol, scope/cutoff/boundary, K, decisionTime, ledger, karşılaştırma ailesi, kaynak kanıtı, holdout/purge, eşik kilidi), `reproduction`, `capitalProtocol`, `sourceEvidence`, `claimVerification`, `observationIntegrity`, `candidates`, durum listeleri, `counts`, `nextStep`, `limitations`, `evidenceHash`, `canonicalHash`.

Çıktı derin dondurulmuştur ve deterministiktir: aynı girdi aynı `canonicalHash`/`evidenceHash` üretir. Girdi olay sırası ve yok sayılan çağıran seçenekleri sonucu değiştirmez.

## Testler

`tests/analysis-c3-strategy-candidates.test.cjs` on test içerir:

1. C3.2'nin ham girdiden yeniden üretimi ve katalog/protokol/scope/cutoff/boundary/K/decisionTime/ledger/karşılaştırma ailesi kimlik doğrulaması;
2. determinizm, holdout kilidi ve 24h+5m purge/embargo;
3. yeterli kanıtla `REJECTED` ve kazanan ilan edilmemesi;
4. güçlü doğrulanmış kanıtla `RESEARCH_CANDIDATE` (terfi yok, `canPromote = false`);
5. sıfır/eksik örneklem ve düşük kapsamın başarı sayılmaması;
6. eksik derinlik ve geçersiz maliyet kanıtının başarı sayılmaması;
7. sentetik sonucun bilimsel kanıt sayılmaması;
8. çağıran `OK`/verified/hash ve kazanan beyanının tek başına kanıt olmaması (kurcalanmış beyan, yalnız beyanla `OK`);
9. zaman sızıntısı: gelecekteki `scanTime` ve holdout içeriğinin `ABSTAIN` üretmesi;
10. karar protokolünün sabit, güvenli ve önceden kilitli olması.

Mevcut 383 JS ve 4 Python testi korunur.

## Sınırlamalar

- Bu modül çevrimdışı bir karar katmanıdır; seçim, terfi, öneri, eşik/parametre değişikliği ve gerçek emir yoktur.
- Sonuçlar yalnız sağlanan doğrulanmış zincir kanıtı kadar kapsamlıdır; eksik veri doldurulmaz, ileri taşınmaz veya interpolasyon yapılmaz.
- `RESEARCH_CANDIDATE` bilimsel bir sonuç değil, bağımsız test için bir ön koşuldur; doğrulama verisi azken tüm adaylar `INSUFFICIENT_EVIDENCE` olur.
- Ağ, D1 yazımı, ücretli servis, Testnet, portföy, gerçek emir, main, canlı site, Dark Analysis ve diğer worktree'ler bu modülden etkilenmez.
