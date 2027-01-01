# AKELMA C5.3 — portföy stres testi ve risk dayanıklılığı araştırması

`server/analysis-c5-3-portfolio-stress.mjs` çevrimdışı, deterministik ve salt araştırma modülüdür. C5.2 donmuş portföy risk raporunu protokol, kanonik hash, kanıt hash'i, kapsam, zaman ve hesap tutarlılığıyla yeniden doğrular; C5.2 girdisini yeniden hesaplar ve donmuş raporla karşılaştırır. Aynı doğrulanmış kayıtlı sanal portföy üzerinde önceden sabit ve belgelenmiş beş bağımsız sentetik stres senaryosunu ayrı ayrı çalıştırır. Gerçek emir üretmez; canlı portföy, stop, strateji, ağırlık, D1, Testnet, ücretli hizmet, canlı site veya C6.1'e dokunmaz.

## Önceden sabit protokol ve sınırlar

`C5_3_PROTOCOL` ve `C5_3_PROTOCOL_HASH` sabittir. C5.1/C5.2 donmuş sınırları korunur:

- `initialCapitalUsdt = 1000`: başlangıç sermayesi.
- `maxOrderNotionalUsdt = 50`: emir başına azami toplam giriş maliyeti (C5.1).
- `maxConcurrentPositions = 20`: azami eşzamanlı açık pozisyon sayısı (C5.1/C5.2).
- `riskBudgetPerTradeUsdt = 10`: işlem başına risk bütçesi (C5.1).
- `maxTotalOpenRiskUsdt = 100`: toplam açık risk üst sınırı (C5.2).
- `maxSingleAssetExposureFractionOfEquity = 0.25`: tek varlık yoğunlaşma sınırı (C5.2).
- `maxAssetGroupExposureFractionOfEquity = 0.40`: varlık grubu yoğunlaşma sınırı (C5.2).

C5.3'e ek sabit stres eşikleri:

- `maxPerPositionScenarioLossUsdt = 10`: pozisyon başına senaryo kaybı 10 USDT'yi aşarsa `per_position_risk_budget_exceeded`.
- `maxAggregateScenarioLossUsdt = 100`: senaryo toplam kaybı 100 USDT'yi aşarsa `aggregate_loss_over_total_open_risk_limit`.
- `maxScenarioLossFractionOfEquity = 0.10`: senaryo kaybı / doğrulanmış işlem sonrası maliyet tabanı özsermaye 0.10'u aşarsa `scenario_loss_fraction_exceeded`.
- Senaryo net piyasa değeri özsermayesi pozitif değilse `non_positive_scenario_net_market_equity`.
- Senaryo mark-to-market piyasa değerlerinde tek varlık > 0.25 ve varlık grubu > 0.40 ise `single_asset_concentration_exceeded` / `asset_group_concentration_exceeded`.
- `scenariosIndependent = true`, `scenarioChainingAllowed = false`: senaryolar birbirine zincirlenmez.
- `scenarioAssumptionsAreSyntheticStress = true`, `scenarioResultsAreScientificRealization = false`, `scenarioResultsAreActualOutcome = false`, `scenarioResultsAreMarketForecast = false`: senaryo varsayımları sentetik strestir; bilimsel gerçekleşme, gerçek sonuç veya piyasa tahmini değildir.
- `scenarioLossIsRealizedLoss = false`, `realizedLossSeparate = true`: senaryo kaybı gerçekleşmiş zarar değildir ve onunla birleştirilmez.
- `missingLiquidityAssumedZeroCostFill = false`: eksik likidite sıfır maliyetli fill sayılmaz.
- `stopPriceGuaranteed = false`, `gapRiskDisclosed = true`: nominal stop garantisi verilmez; gap kaybı ayrıca açıklanır.
- `doubleCountingAllowed = false`, `countsPlannedQtyAsOpenPosition = false`: nakit/maliyet tabanı/piyasa değeri çift sayılmaz; C5.1 aday planı gerçekleşmiş pozisyon sayılmaz.

Eşikler sonuçtan sonra değiştirilemez. `forbiddenOverrides` kapsamındaki kök alanlar (`scenarioOverrides`, `stressOverrides`, `marketDropFraction`, `stressedCorrelation`, `gapBelowStopFractionOfEntryPrice`, `sellSlippageRate`, `maxScenarioLossFractionOfEquity`, `maxAggregateScenarioLossUsdt`, `maxPerPositionScenarioLossUsdt`, `protocol`, `protocolVersion`, vb.) ve `thresholdOverrides`/`riskOverrides` gibi üst düzey alanlar `rule_override_forbidden` ile reddedilir. Çağıranın kök seviyedeki `status="OK"`, `verified`, `canTrade`, `order` beyanları tek başına kanıt değildir; rapor `callerClaimsTrusted=false` taşır.

## Girdi sözleşmesi

C5.3 girdisi, C5.2 girdisinin kanıt alanlarını aynen taşır ve üzerine donmuş C5.2 raporunu ekler:

```json
{
  "scope": { "experimentId": "...", "collectionPeriod": "...", "scoreDefinitionId": "..." },
  "cutoff": 1790000460000,
  "scanTime": 1789999200000,
  "decisionTime": 1789999230000,
  "symbol": "AAAUSDT",
  "priceUnit": "USDT",
  "K": { "experimentId": "...", "scanTime": 1789999200000, "symbol": "AAAUSDT", "scanKey": "exp:1789999200000" },
  "synthetic": false,
  "references": {
    "c5_1Version": "analysis-c5-1-position-sizing-v1",
    "c5_1ProtocolHash": "...",
    "c4_1Version": "analysis-c4-1-venmil-entry-price-v1",
    "c4_1ProtocolHash": "...",
    "c4_2Version": "analysis-c4-2-stop-target-v1",
    "c4_2ProtocolHash": "...",
    "c5_2Version": "analysis-c5-2-portfolio-risk-v1",
    "c5_2ProtocolHash": "..."
  },
  "candidate": { "symbol": "AAAUSDT", "assetGroup": "group-a", "newPositionId": "p-new", "sizingResearch": { "/* donmuş C5.1 raporu */": true } },
  "portfolio": {
    "initialCapitalUsdt": 1000,
    "freeCashUsdt": 900.000279081,
    "reservedUsdt": 99.999720919,
    "openPositions": [
      {
        "positionId": "p-b",
        "symbol": "BBBUSDT",
        "assetGroup": "group-b",
        "reservedUsdt": 49.9998604595,
        "sizingResearch": { "/* donmuş C5.1 raporu */": true }
      }
    ],
    "openPositionCount": 1,
    "source": "...", "version": "...", "eventTime": 0, "asOf": 0, "availableAt": 0
  },
  "market": { "marks": { "/* doğrulanmış mark fiyatları */": true }, "candles": { "/* kapalı 1h mumları */": true } },
  "c5_2Research": { "/* donmuş C5.2 portföy risk raporu */": true }
}
```

`c5_2Research` yerine `priorResearch` veya `stressBasis` alan adı da kabul edilir. C5.2 raporu eksikse, hash'i bozuksa, protokolü/kapsamı/K'sı/zamanı uyuşmuyorsa, güvenli olmayan bayrak taşıyorsa veya ham kanıttan yeniden hesaplanan C5.2 raporuyla eşleşmiyorsa sonuç `ABSTAIN` olur.

## C5.2 donmuş kanıtın yeniden doğrulanması

C5.3 yalnız hash kontrolüne güvenmez; donmuş C5.2 raporunu ve ham kanıtı birlikte denetler:

- `version` ve `protocolHash` sabit C5.2 sürümü/protokol hash'i ile eşleşir; gömülü `protocol` nesnesinin kanonik hash'i de aynı sabite eşittir.
- `canonicalHash` raporun kendi içeriğinden yeniden hesaplanan kanonik hash ile; `evidenceHash` C5.2 kanıt alt kümesinden yeniden hesaplanan hash ile eşleşir.
- `status = "OK"`, `decision` değeri `RESEARCH_PORTFOLIO_RISK_OK` veya `RESEARCH_RISK_RED`, `order = null`, `canTrade = false`, `sendsRealOrders = false` ve güvenli `safety` bayrakları doğrulanır.
- `scope` üç alanla, `symbol`, `K` (experimentId, scanTime, symbol, scanKey), `scanKey`, `scanTime`, `decisionTime` ve `cutoff` kök girdiyle birebir eşleşir.
- `synthetic` kök girdiyle uyuşur; `synthetic=true` ayrı `SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE` etiketiyle `ABSTAIN` olur.
- C5.2 girdisi (`scope`, `cutoff`, `scanTime`, `decisionTime`, `symbol`, `priceUnit`, `K`, `synthetic`, `references`, `candidate`, `portfolio`, `market`) `evaluateC5_2PortfolioRisk` ile yeniden hesaplanır. Ham kanıt C5.2 kurallarını geçmezse `c5_2_input_invalid`; yeniden hesaplanan `canonicalHash`/`evidenceHash` donmuş raporla eşleşmezse `c5_2_recomputation_mismatch` oluşur. Böylece tahrif edilmiş bir rapor kendi hash'leri yeniden hesaplansa bile yakalanır; hash veya `verified` beyanı tek başına kaynak kanıtı değildir.
- Hesap tutarlılığı ayrıca denetlenir (`c5_2_accounting_mismatch`): `equity.basisSeparated = true`, `equity.doubleCounting = false`, maliyet tabanı özsermayesi = serbest nakit + ayrılan, piyasa değeri özsermayesi = serbest nakit + mevcut pozisyon piyasa değeri, işlem sonrası maliyet tabanı = işlem öncesi maliyet tabanı, işlem sonrası piyasa değeri = işlem sonrası nakit + mevcut piyasa değeri + aday piyasa değeri, toplam açık risk = mevcut açık risk + aday net stop riski.
- Kayıtlı her pozisyonun `positionId` değeri tekil olmalıdır; eksik veya tekrar kimlik `position_id_missing` / `duplicate_position_id` ile `ABSTAIN` olur. Aday `newPositionId` mevcut kimlikle çakışamaz.
- Kayıtlı her pozisyonun `reservedUsdt` değeri ve donmuş C5.1 `sizing` değerleri C5.2 raporundaki pozisyon kaydıyla (qty, tahmini toplam maliyet, net stop riski, sembol, varlık grubu) birebir eşleşmelidir.
- Kaynak/sürüm damgaları (`source`, `version`, `eventTime`, `asOf`, `availableAt`), `K`/`scanTime`/`decisionTime`, `scope`/`cutoff` kontrolleri C5.2 yeniden hesabında uygulanır; eksik, çelişkili, gelecekteki veya sentetik kanıt `ABSTAIN` olur.

## Kayıtlı portföy ve aday planı

Stres senaryoları yalnız **kayıtlı açık pozisyonlar** (`portfolio.openPositions`) üzerinde çalışır. Her pozisyonun miktarı kendi donmuş C5.1 `sizing.qtyExact` değerinden, giriş ve stop fiyatı kendi donmuş C5.1 `sizing` alanlarından, mark fiyatı C5.2 raporundaki doğrulanmış mark fiyatından gelir. C5.1 aday `sizing` miktarı yalnız planlanan araştırma miktarıdır; gerçekleşmiş pozisyon sayılmaz ve stres senaryolarına dahil edilmez (`candidatePlan.countedAsOpenPosition = false`, `plannedQtyCountedAsOpenPosition = false`). Aday yalnız C5.2 kanıtının zorunlu parçasıdır.

## Bağımsız senaryolar

Beş senaryo da aynı doğrulanmış kayıtlı portföy tabanından başlar; bir senaryonun sonucu diğerine girmez. Tüm senaryolar sabit sentetik stres varsayımlarıdır ve `syntheticStress = true` etiketi taşır.

### Özsermaye tabanı ve çift sayım

```text
costBasisEquity           = freeCashUsdt + reservedUsdt                    (= 1000 USDT, doğrulanmış C5.2)
baselineMarketValueEquity = freeCashUsdt + sum(kayıtlı qty * doğrulanmış mark)
scenarioNetMarketValue    = freeCashUsdt + sum(senaryo pozisyon değeri)
estimatedScenarioLoss     = baselineMarketValueEquity - scenarioNetMarketValue
lossFractionOfEquity      = estimatedScenarioLoss / costBasisEquity
```

- Senaryo net piyasa değeri serbest nakit ile senaryo pozisyon değerini içerir; ayrılan maliyet (`reservedUsdt`) piyasa değerine ikinci kez eklenmez (`reservedNotAddedToMarketValue = true`, `doubleCounting = false`).
- Kayıp/özsermaye oranının paydası doğrulanmış işlem sonrası maliyet tabanı özsermayedir (1000 USDT). Ayrılan maliyetler çift sayılmaz.
- `realizedLossUsdt = null` döner; senaryo kaybı gerçekleşmiş zarar değildir ve gerçekleşmiş zararla birleştirilmez.

### 1. `market_decline` — piyasa düşüşü

- Sabit varsayım: `marketDropFraction = 0.10`. Tüm kayıtlı pozisyonların doğrulanmış mark fiyatı %10 düşer (`mark * 0.90`). Çıkış varsayılmaz; maliyet 0'dır.
- Mark-to-market sonrası piyasa değeri ve yoğunlaşma yeniden hesaplanır.

### 2. `correlation_stress` — eşzamanlı korelasyon stresi

- Sabit varsayım: `simultaneousAdverseMoveFraction = 0.08`, `stressedCorrelation = 1.0`. Tüm kayıtlı pozisyonlar eşzamanlı olarak %8 düşer.
- `stressedCorrelation = 1.0` sentetik stres varsayımıdır, ölçülmüş korelasyon değildir (`measuredCorrelation = false`, `stressedCorrelationIsAssumption = true`). Çıkış varsayılmaz; maliyet 0'dır.

### 3. `stop_gap` — stop boşluğu

- Sabit varsayım: `gapBelowStopFractionOfEntryPrice = 0.02`; satış ücreti 0.001, satış kayması 0.0005.
- Çıkış fiyatı: `min(doğrulanmış mark, stopPrice - 0.02 * entryPrice)`, sıfırın altına inmez. Pozisyon zorunlu stop çıkışıyla kapanır.
- Çıkış net değeri `qty * çıkış fiyatı * (1 - 0.001 - 0.0005)`; maliyetler `exitFee` ve `exitSlippage` olarak ayrı raporlanır.
- Nominal stop garantisi yoktur (`stopPriceGuaranteed = false`). Senaryo kaybı gerçek stop boşluğu kaybını gösterir; gerçek gap kaybı pozisyon başına 10 USDT risk bütçesini ve 100 USDT toplam risk sınırını aşabilir. Gerçek gap kaybı bu sabit varsayımdan daha büyük olabilir.

### 4. `spread_slippage_increase` — spread/kayma artışı

- Sabit varsayım: çıkış doğrulanmış mark fiyattan; satış ücreti 0.001, kayma 0.005 (toplam 0.006).
- Çıkış net değeri `qty * mark * (1 - 0.006)`. Kayıp maliyet kaynaklıdır ve maliyetler ayrı raporlanır.

### 5. `liquidity_decrease` — likidite azalması

- Sabit varsayım: çıkış doğrulanmış mark fiyattan; satış ücreti 0.001, ek likidite kayması 0.03 (toplam 0.031).
- Eksik likidite sıfır maliyetli fill sayılmaz (`missingLiquidityAssumedZeroCostFill = false`, `liquidityStressNotAZeroCostFill = true`); gerçek fill daha kötü olabilir veya hiç gerçekleşmeyebilir (`actualFillMayBeWorseOrImpossible = true`).

### Senaryo eşik ihlalleri

Her senaryo için ayrı ayrı hesaplanır ve `thresholdViolations` / `breaches` listesinde raporlanır:

- Pozisyon başına senaryo kaybı > 10 USDT → `per_position_risk_budget_exceeded`.
- Toplam senaryo kaybı > 100 USDT → `aggregate_loss_over_total_open_risk_limit`.
- Senaryo kaybı / maliyet tabanı özsermaye > 0.10 → `scenario_loss_fraction_exceeded`.
- Senaryo net piyasa değeri özsermayesi <= 0 → `non_positive_scenario_net_market_equity`.
- Mark-to-market senaryolarında senaryo tek varlık maruziyeti / senaryo piyasa değeri özsermayesi > 0.25 → `single_asset_concentration_exceeded`; varlık grubu > 0.40 → `asset_group_concentration_exceeded`.
- Çıkış senaryolarında pozisyonlar kapandığı için yoğunlaşma uygulanmaz (`concentration.applies = false`, `reason = "positions_exited_in_scenario"`).

Her senaryo ayrıca şunları taşır: `assumptions`, `baseline`, `positions` (kayıtlı miktar, giriş, stop, mark, senaryo fiyatı, senaryo değeri, maliyetler, kayıp, nominal stop riski, bütçe aşımı), `netMarketValue`, `costs` (çıkış notional, ücret, kayma, toplam çıkış maliyeti), `estimatedLossUsdt`, `estimatedLossExact`, `estimatedLossFractionOfEquity`, `concentration`, `thresholdViolations`, `withinThresholds`, `syntheticStress`, `realizedLossUsdt = null`.

## Etiketler ve kararlar

- **ABSTAIN / `ABSTAIN_EVIDENCE_NOT_VERIFIED`**: herhangi bir kanıt, zaman, sıra, kaynak/sürüm, tekil pozisyon kimliği, C5.2 doğrulaması, hesap tutarlılığı veya ham kanıt yeniden hesaplaması geçmezse. `scenarios = null`, `order = null`, `canTrade = false`, `sendsRealOrders = false`.
- **OK / `RESEARCH_STRESS_OK`** (`researchLabel = RESEARCH_STRESS_WITHIN_LIMITS`): kanıt geçerli ve hiçbir senaryoda eşik ihlali yok.
- **OK / `RESEARCH_STRESS_RED`** (`researchLabel = RESEARCH_STRESS_EXCEEDED`): kanıt geçerli ancak en az bir senaryoda eşik ihlali var. `breaches` girdileri `senaryoId:ihlal` biçimindedir; `scenarioBreaches` senaryo bazlı listeyi taşır.

Senaryo sonuçları her durumda sentetik stres etiketi taşır: `scenarioAssumptionsAreSyntheticStress = true`, `scenarioResultsAreScientificRealization = false`, `scenarioResultsAreActualOutcome = false`, `scenarioResultsAreMarketForecast = false`, `scenarioLossIsRealizedLoss = false`, `realizedLossUsdt = null`, `scientificEvidence = false`, `underlyingEvidenceVerified` yalnız doğrulanmış kanıtta `true` olur. `evidenceStatus` altındaki portföy kanıtının durumunu gösterir (`VERIFIED_EVIDENCE`, `SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE`, `ABSTAIN_NO_EVIDENCE`).

Her durumda `order = null`, `canTrade = false`, `sendsRealOrders = false` olur; otomatik ağırlık, portföy, stop veya canlı strateji değişikliği yoktur (`changesWeights = false`, `automaticWeightChange = false`, `changesPortfolio = false`, `changesLiveStop = false`, `changesStrategy = false`, `writesD1 = false`).

## Çıktı ve API

Dışa aktarılanlar: `evaluateC5_3PortfolioStress`, `evaluatePortfolioStressResearch`, `evaluateC5_3`, `getC5_3Protocol`, sabitler (`ANALYSIS_C5_3_VERSION`, `ANALYSIS_C5_3_SCHEMA_VERSION`, `C5_3_PROTOCOL`, `C5_3_PROTOCOL_HASH`, `C5_3_STATUS`, `C5_3_DECISION`, `C5_3_LABELS`, `C5_3_EVIDENCE_STATUS`, `C5_3_SCENARIO_STRESS_LABEL`, `ANALYSIS_C5_3_SAFETY`).

Rapor başlıca alanlar: `version`, `schemaVersion`, `protocolVersion`, `protocolHash`, `protocol`, `safety`, `status`, `decision`, `researchLabel`, `unknown`, `synthetic`, `scientificEvidence`, `underlyingEvidenceVerified`, `evidenceStatus`, `scenarioStressLabel`, `scenarioAssumptionsAreSyntheticStress`, `scenarioResultsAreScientificRealization`, `scenarioResultsAreActualOutcome`, `scenarioResultsAreMarketForecast`, `scenarioLossIsRealizedLoss`, `scenarioLossSeparateFromRealizedLoss`, `realizedLossUsdt`, `reasons`/`issues`, `breaches`, `scenarioBreaches`, `scope`, `cutoff`, `scanTime`, `decisionTime`, `K`, `symbol`, `scanKey`, `priceUnit`, `references`, `callerClaimsTrusted`, `priorResearch`, `priorVerification`, `candidatePlan`, `portfolio`, `baseline`, `scenarios`, `scenarioSummary`, `thresholds`, `stopPriceGuaranteed`, `gapRiskDisclosed`, `missingLiquidityAssumedZeroCostFill`, `plannedQtyCountedAsOpenPosition`, `doubleCounting`, `order`, `canTrade`, `sendsRealOrders`, `limitations`, `evidenceHash`, `canonicalHash`.

## Testler

`tests/analysis-c5-3-portfolio-stress.test.cjs` 14 deterministik testi kapsar: gerçek C5.1/C5.2 değerlendiricilerinden üretilmiş donmuş raporlarla pozitif akış ve tekrar; beş bağımsız senaryo ve varsayım etiketleri; maliyet/yuvarlama ile kesin rasyonel hesap; stop boşluğu ve nominal stop riskinin aşılması; likidite azalmasında sıfır maliyetli fill varsayılmaması; çift sayım olmaması ve nakit/maliyet tabanı/piyasa değeri ayrımı; C5.1 aday planının kayıtlı pozisyon sayılmaması; pozisyon başına, toplam, kayıp/özsermaye ve yoğunlaşma eşik ihlallerinde araştırma RED; C5.2 hash/protokol/kapsam/zaman tahrifi, hash'ler yeniden hesaplandığında bile yeniden hesap uyuşmazlığı, tekil pozisyon kimliği ve gelecekteki kanıt ABSTAIN; K/scanTime/decisionTime/cutoff/zaman sızıntısı; sentetik girdinin ayrı ABSTAIN etiketi; sabit eşik ve protokolün çağıran bayraklarıyla değiştirilememesi; stop garantisi olmaması ve senaryo kaybının gerçekleşmiş zarardan ayrılması.
