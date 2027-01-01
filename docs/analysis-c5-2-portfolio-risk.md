# AKELMA C5.2 — portföy toplam riski, yoğunlaşma ve korelasyon araştırması

`server/analysis-c5-2-portfolio-risk.mjs` çevrimdışı, deterministik ve salt araştırma modülüdür. C5.1 donmuş pozisyon miktarı raporlarını protokol, kanonik hash, kanıt hash'i ve alan tutarlılığıyla yeniden doğrular; mevcut açık pozisyonlar ve aday için net maliyetli stop risklerini, toplam açık riski, coin/varlık grubu yoğunlaşmasını, BTC/ETH ve pozisyonlar arası korelasyonu hesaplar. Nakit + ayrılan maliyet tabanı özsermayesi ile güncel doğrulanmış piyasa değeri özsermayesi ayrı raporlanır. Gerçek emir üretmez; canlı portföy, stop, strateji, ağırlık, D1, Testnet, ücretli servis, canlı site veya C5.3'e dokunmaz.

## Önceden sabit protokol ve eşikler

`C5_2_PROTOCOL` ve `C5_2_PROTOCOL_HASH` sabittir. C5.1 donmuş sınırlarıyla uyumludur:

- `initialCapitalUsdt = 1000`: başlangıç sermayesi.
- `maxOrderNotionalUsdt = 50`: emir başına azami toplam giriş maliyeti (C5.1).
- `maxConcurrentPositions = 20`: azami eşzamanlı açık pozisyon sayısı (C5.1).
- `riskBudgetPerTradeUsdt = 10`: işlem başına sabit risk bütçesi (C5.1).
- `maxTotalOpenRiskUsdt = 100`: mevcut pozisyonlar ve adayın net maliyetli stop riskleri toplamı için sabit üst sınır (başlangıç sermayesinin %10'u).
- `maxSingleAssetExposureFractionOfEquity = 0.25`: tek coin/varlık yoğunlaşma üst sınırı (piyasa değeri özsermayesinin %25'i).
- `maxAssetGroupExposureFractionOfEquity = 0.40`: varlık grubu yoğunlaşma üst sınırı (%40).
- `correlation.timeframe = "1h"`, `lookbackBars = 48`, `minCommonReturnSamples = 20`: korelasyon için son 48 getiri (en fazla 49 ortak kapalı 1h mum) ve en az 20 ortak getiri örneklemi.
- `correlation.highCorrelationThreshold = 0.70`: `|korelasyon| >= 0.70` yüksek korelasyon eşiği.
- `correlation.returnDefinition = "ln(close[t] / close[t-1]) on aligned common closed 1h bars"`.
- `benchmarkSymbols = ["BTCUSDT", "ETHUSDT"]`.
- `stopGuaranteed = false`, `gapRiskDisclosed = true`, `correlationCanChangeDisclosed = true`.
- `correlation.missingCorrelationTreatedAsZero = false`: eksik korelasyon asla sıfır sayılmaz.
- `doubleCountingAllowed = false`: ayrılan maliyet tabanı ile piyasa değeri birlikte toplanmaz.

Eşikler sonuçtan sonra değiştirilemez; `forbiddenOverrides` ve `thresholdOverrides`/`correlationOverrides` gibi üst düzey alanlar reddedilir (`rule_override_forbidden`).

Çağıranın kök seviyedeki `status="OK"`, `verified`, `ok`, `canonicalHash`, `evidenceHash` beyanları tek başına kanıt değildir; rapor `callerClaimsTrusted=false` taşır.

## Girdi sözleşmesi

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
    "c4_2ProtocolHash": "..."
  },
  "candidate": {
    "symbol": "AAAUSDT",
    "assetGroup": "group-a",
    "newPositionId": "opsiyonel-yeni-pozisyon-kimliği",
    "sizingResearch": { "/* doğrulanmış C5.1 raporu */": true }
  },
  "portfolio": {
    "initialCapitalUsdt": 1000,
    "freeCashUsdt": 900,
    "reservedUsdt": 100,
    "openPositions": [
      {
        "positionId": "p-1",
        "symbol": "BBBUSDT",
        "assetGroup": "group-b",
        "reservedUsdt": 49.9998604595,
        "sizingResearch": { "/* doğrulanmış C5.1 raporu */": true }
      }
    ],
    "openPositionCount": 1,
    "source": "...", "version": "...",
    "eventTime": 0, "asOf": 0, "availableAt": 0
  },
  "market": {
    "marks": {
      "AAAUSDT": { "symbol": "AAAUSDT", "priceUnit": "USDT", "price": 100, "source": "...", "version": "...", "eventTime": 0, "asOf": 0, "availableAt": 0 }
    },
    "candles": {
      "AAAUSDT": {
        "symbol": "AAAUSDT", "timeframe": "1h", "priceUnit": "USDT",
        "bars": [{ "openTime": 0, "closeTime": 3599999, "open": 100, "high": 101, "low": 99, "close": 100, "closed": true }],
        "source": "...", "version": "...", "eventTime": 0, "asOf": 0, "availableAt": 0
      },
      "BTCUSDT": { "/* aynı yapı */": true },
      "ETHUSDT": { "/* aynı yapı */": true }
    }
  }
}
```

Zorunlu piyasa sembolleri: aday sembolü, açık pozisyon sembolleri, `BTCUSDT` ve `ETHUSDT`. Her biri için hem doğrulanmış mark fiyatı hem de kapalı 1h mum serisi gerekir. Aynı sembol için aday ve pozisyonların `assetGroup` değeri çelişirse `asset_group_conflict` ile `ABSTAIN` olur. Her pozisyonun `reservedUsdt` değeri donmuş C5.1 raporundaki `sizing.estimatedTotalCostExact` ile birebir eşleşmelidir.

## C5.1 donmuş kanıtın yeniden doğrulanması

Aday ve her mevcut pozisyon için verilen C5.1 raporu yalnız hash kontrolüyle kabul edilmez; modül şunları yeniden doğrular:

- `version` ve `protocolHash` sabit C5.1 sürümü/protokol hash'i ile eşleşir; gömülü `protocol` nesnesinin kanonik hash'i de aynı sabite eşittir.
- `canonicalHash` yeniden hesaplanan kanonik hash ile; `evidenceHash` C5.1 kanıt alt kümesinden yeniden hesaplanan hash ile eşleşir.
- `status = "OK"`, `decision = "RESEARCH_POSITION_SIZE_OK"`, `order = null`, `canTrade = false`, `sendsRealOrders = false` ve güvenli `safety` bayrakları doğrulanır.
- `scope` üç alanla güncel kapsamla; `symbol` ve `K` sembol/deneyimle uyumludur. Adayda `K.scanTime`, `scanTime`, `decisionTime` güncel zamanlarla birebir eşleşir. Mevcut pozisyonda raporun kendi `scanTime <= decisionTime <= cutoff` sırası ve `decisionTime <= güncel decisionTime`, `cutoff <= güncel cutoff` koşulları aranır.
- `sizing` alanları kesin rasyonel aritmetikle doğrulanır: `qtyExact > 0`, `estimatedTotalCostExact = qty * entryCostPerUnit`, `netStopLossAtStopExact = qty * netStopLossPerUnit`, stop < giriş, toplam maliyet <= 50 USDT, stop kaybı <= 10 USDT, `applied = true`, `allInequalitiesVerified = true` ve tüm `checks` doğru, `stopPriceGuaranteed = false`, `gapRiskDisclosed = true`.
- Hash'i yeniden hesaplanmış olsa bile alan tutarlılığı bozuk rapor `*_sizing_inconsistent` ile reddedilir; eklenen `verified:true` gibi çağıran bayrakları hash'i bozar veya dikkate alınmaz.

## Zaman, sıra ve kanıt kuralları

- `scope` üç alanı dolu; `cutoff`, `scanTime`, `decisionTime` güvenli tamsayı; `scanTime <= decisionTime <= cutoff`.
- `K.experimentId`, `K.scanTime`, `K.symbol` ve varsa `scanKey` çağıran girdisiyle eşleşir; `scanKey = experimentId:scanTime`.
- `portfolio`, her mark ve her mum serisi `source`/`version` ve `eventTime <= asOf <= availableAt` taşır.
- `availableAt <= decisionTime`, `asOf/availableAt <= cutoff`, `asOf >= scanTime`; ihlalde `*_future_evidence`, `*_after_cutoff`, `*_time_missing`, `*_source_missing`, `*_time_order_invalid`, `*_stale_before_scan`, `*_asof_after_decision` oluşur.
- `ohlc`, `candles`, `fillPrice`, `fill`, `fills`, `executedQty`, `fakeFill`, `futurePrice` gibi kök alanlar ve `usesFutureData`, `hindsight`, `lookahead` bayrakları reddedilir (`ohlc_or_future_realization_forbidden`, `future_data_forbidden`, `hindsight_forbidden`). Mumlar yalnız `market.candles` altında kanıt damgalı veri olarak kabul edilir.
- `synthetic=true` sonuç `ABSTAIN` ve `SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE` ile ayrı etiketlenir; `scientificEvidence=false`. Donmuş raporun `synthetic` değeri girdiyle uyuşmazsa `*_synthetic_mismatch` oluşur.
- Eksik, çelişkili, gelecekteki veya sentetik kanıt aynı şekilde `ABSTAIN` olur; `risk`, `equity`, `concentration` `null` döner ve emir üretilmez.

## Risk, yoğunlaşma ve özsermaye hesabı

Her açık pozisyonun net maliyetli stop riski donmuş C5.1 raporundaki `sizing.netStopLossAtStopExact` değeridir; adayın riski de kendi donmuş C5.1 raporundan gelir:

```text
existingOpenRisk    = sum(existing positions netStopLossAtStopExact)
candidateNetStopRisk = candidate netStopLossAtStopExact
totalOpenRisk       = existingOpenRisk + candidateNetStopRisk

costBasisEquity           = freeCashUsdt + reservedUsdt
marketValueEquity         = freeCashUsdt + sum(existing qty * verified mark price)
postTradeFreeCash         = freeCashUsdt - candidate estimatedTotalCostExact
postTradeReserved         = reservedUsdt + candidate estimatedTotalCostExact
postTradeCostBasisEquity  = postTradeFreeCash + postTradeReserved    (= costBasisEquity)
postTradeMarketValueEquity = postTradeFreeCash + existing market value + candidate qty * verified mark price
```

- Maliyet tabanı özsermayesi ayrılan bakiyeyi içerir; piyasa değeri özsermayesi ayrılan bakiyeyi ikinci kez eklemez. Böylece çift sayım olmaz (`doubleCounting=false`).
- Coin yoğunlaşması: her sembolün mevcut piyasa değeri + aday piyasa değeri toplamının işlem sonrası piyasa değeri özsermayesine oranı.
- Varlık grubu yoğunlaşması: aynı `assetGroup` altındaki sembol maruziyetlerinin toplamının aynı özsermayeye oranı.
- Aday alımı serbest nakitten ödenir; `postTradeFreeCash < 0` ise `insufficient_free_cash`, işlem sonrası piyasa değeri özsermayesi pozitif değilse `non_positive_market_equity` ile `ABSTAIN` olur.
- Açık pozisyon sayısı 20'yi aşarsa `max_concurrent_positions_exceeded` ile `ABSTAIN` olur; C5.1'in 20 pozisyon sınırı korunur.

## Korelasyon hesabı ve kontroller

- Yalnız karar anında mevcut, `closed=true` ve `closeTime <= decisionTime` olan 1h mumlar kullanılır. Açık veya gelecekteki mum `candle_not_closed` / `candle_after_decision` ile `ABSTAIN` yapar.
- Mumlar `openTime` (1h UTC hizalı) üzerinden ortak küme olarak hizalanır. Her seride çakışan `openTime` `candle_overlap`, sırasız mum `candle_not_sorted`, hizasız zaman `candle_time_misaligned` oluşturur.
- Her çift için son `lookbackBars = 48` getiriye karşılık en fazla 49 ortak mum alınır. Ortak getiri sayısı `minCommonReturnSamples = 20`'den azsa `correlation_insufficient_common_samples` oluşur.
- Ortak mumlar arasında 1 saatlik ardışıklık yoksa (boşluk) `correlation_gap`; getirilerde sıfır varyans varsa `correlation_zero_variance` oluşur.
- Getiriler `ln(close[t]/close[t-1])` ile hesaplanır; Pearson korelasyonu 12 ondalığa yuvarlanır ve `[-1, 1]` aralığına kırpılır.
- Tüm sembol çiftleri (aday, mevcut pozisyon sembolleri, BTCUSDT, ETHUSDT) hesaplanır ve `pairs`, `candidateVsBtc`, `candidateVsEth`, `btcVsEth`, `candidateVsPositions`, `positionPairs`, `highCorrelationPairs` alanlarında raporlanır.
- Herhangi bir çift için korelasyon hesaplanamazsa `correlation` alanı `null` kalır ve sonuç `ABSTAIN` olur; eksik korelasyon sıfır olarak yazılmaz (`missingCorrelationTreatedAsZero=false`).

## Kararlar

- **ABSTAIN / `ABSTAIN_EVIDENCE_NOT_VERIFIED`**: herhangi bir kanıt, zaman, sıra, C5.1 doğrulaması, portföy, piyasa, mum veya korelasyon koşulu geçmezse.
- **OK / `RESEARCH_PORTFOLIO_RISK_OK`** (`researchLabel = RESEARCH_PORTFOLIO_RISK_WITHIN_LIMITS`): kanıt geçerli ve hiçbir sabit eşik aşılmamış.
- **OK / `RESEARCH_RISK_RED`** (`researchLabel = RESEARCH_PORTFOLIO_RISK_EXCEEDED`): kanıt geçerli ancak eşik ihlali var. `breaches` listesi `total_open_risk_exceeded` (> 100 USDT), `single_asset_concentration_exceeded` (> %25), `asset_group_concentration_exceeded` (> %40), `high_correlation_exceeded` (`|r| >= 0.70`) değerlerini taşır.

Her durumda `order = null`, `canTrade = false`, `sendsRealOrders = false` olur; canlı emir, portföy değişikliği, stop değişikliği veya D1 yazımı yoktur.

## Stop boşluğu ve korelasyonun değişebilirliği

Stop seviyesinde kayıp donmuş C5.1 miktarı ve net maliyetle hesaplanır, ancak stop fiyatından garantili gerçekleşme yoktur (`stopPriceGuaranteed=false`). Fiyat boşluğu veya yetersiz likiditede gerçekleşme olay anındaki doğrulanmış bid-depth üzerinden oluşur; gerçek gap kaybı işlem başına 10 USDT risk bütçesini ve 100 USDT toplam açık risk sınırını aşabilir. Bu modül sahte fill veya garanti gerçekleşme üretmez.

Korelasyon yalnız geçmiş ortak kapalı 1h mumlardan tahmin edilir ve zamanla değişebilir (`correlationCanChangeDisclosed=true`). Geçmişte düşük veya yüksek korelasyon gelecekte aynı kalacağını garanti etmez; rejim değişimi, likidite ve haber etkileri korelasyonu bozabilir.

## Çıktı ve API

Dışa aktarılanlar: `evaluateC5_2PortfolioRisk`, `evaluatePortfolioRiskResearch`, `evaluateC5_2`, `getC5_2Protocol`, sabitler (`ANALYSIS_C5_2_VERSION`, `ANALYSIS_C5_2_SCHEMA_VERSION`, `C5_2_HOUR_MS`, `C5_2_PROTOCOL`, `C5_2_PROTOCOL_HASH`, `C5_2_STATUS`, `C5_2_DECISION`, `C5_2_LABELS`, `C5_2_EVIDENCE_STATUS`, `ANALYSIS_C5_2_SAFETY`).

Rapor başlıca alanlar: `version`, `schemaVersion`, `protocolVersion`, `protocolHash`, `protocol`, `safety`, `status`, `decision`, `researchLabel`, `unknown`, `synthetic`, `scientificEvidence`, `evidenceStatus`, `reasons`/`issues`, `breaches`, `scope`, `cutoff`, `scanTime`, `decisionTime`, `K`, `symbol`, `scanKey`, `priceUnit`, `references`, `callerClaimsTrusted`, `candidate`, `portfolio`, `market`, `risk`, `equity`, `concentration`, `correlation`, `thresholds`, `stopPriceGuaranteed`, `gapRiskDisclosed`, `correlationCanChangeDisclosed`, `order`, `canTrade`, `sendsRealOrders`, `limitations`, `evidenceHash`, `canonicalHash`.

## Testler

`tests/analysis-c5-2-portfolio-risk.test.cjs` şunları kapsar: gerçek C5.1 değerlendiricisinden üretilmiş donmuş raporlarla pozitif akış, tekrar ve deterministik hash; 100 USDT toplam risk aşımında araştırma RED; tek varlık %25 ve varlık grubu %40 yoğunlaşma RED; `|r| >= 0.70` yüksek korelasyon RED; yetersiz ortak örneklem, sıfır varyans, boşluk, çakışma ve eksik mumlarda korelasyon sıfır sayılmadan ABSTAIN; gelecekteki/açık/gelecek damgalı kanıt ve zaman sızıntısı ABSTAIN; hash/verified beyanının tek başına kanıt olmaması, alan tahrifi, protokol/kapsam/pozisyon hash uyuşmazlıkları; eksik/çelişkili portföy kanıtı, rezerv maliyet ve toplam uyuşmazlığı, tekrar pozisyon kimliği, varlık grubu çelişkisi, sayım uyuşmazlığı, kaynak/zaman sırası hataları; sentetik kanıtın ayrı ABSTAIN etiketi; maliyet tabanı ile piyasa değeri özsermayesinin ayrılması ve çift sayım olmaması; sabit eşik/protokol ve çağıran bayrak reddi; `K`/`scanTime`/`decisionTime`, kapsam/cutoff uyuşmazlıkları; 21 pozisyonda C5.1 uyumlu ret.
