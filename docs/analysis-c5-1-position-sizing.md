# AKELMA C5.1 — sermaye ve risk bazlı spot sanal pozisyon miktarı araştırması

`server/analysis-c5-1-position-sizing.mjs` çevrimdışı, deterministik ve salt araştırma modülüdür. C4.1 ve C4.2'nin donmuş giriş/stop/hedef raporlarını sürüm, protokol hash'i, kanonik hash ve alan tutarlılığıyla doğrular; sabit sermaye, emir üst sınırı, eşzamanlı pozisyon sayısı ve işlem başına risk bütçesi altında güvenli aşağı yuvarlama ile azami sanal pozisyon miktarını hesaplar. Gerçek emir üretmez; canlı portföy, stop, strateji, ağırlık, D1, Testnet, ücretli servis, canlı site veya C5.2'ye dokunmaz.

## Önceden sabit protokol

`C5_1_PROTOCOL` ve `C5_1_PROTOCOL_HASH` sabittir:

- `initialCapitalUsdt = 1000`: başlangıç sermayesi.
- `maxOrderNotionalUsdt = 50`: emir başına azami toplam giriş maliyeti (alış komisyonu ve kayması dahil).
- `maxConcurrentPositions = 20`: azami eşzamanlı açık pozisyon sayısı.
- `riskBudgetPerTradeUsdt = 10`: işlem başına sabit risk bütçesi (başlangıç sermayesinin %1'i). Stop seviyesindeki net maliyetli kayıp bu bütçeyi aşamaz.
- `netRewardRiskRatio = 2/1`: C4.1 donmuş net ödül/risk oranı; giriş, stop, hedef ve maliyetlerle yeniden doğrulanır.
- `qtyRounding = "floor_to_lot"`: miktar lot adımına aşağı yuvarlanır.
- `priceTickVerified = true`: giriş, stop ve hedef fiyatları tick katı olmalıdır.
- `stopGuaranteed = false`, `gapRiskDisclosed = true`: stop fiyatından garantili gerçekleşme varsayılmaz.
- Maliyet modeli: alış maliyeti `entryPrice * (1 + buyFeeRate + buySlippageRate)`, stop satış getirisi `stopPrice * (1 - sellFeeRate - sellSlippageRate)` ile bir kez uygulanır.
- `forbiddenOverrides`: protokol, sermaye, emir sınırı, pozisyon sayısı, risk bütçesi, miktar ve seviye alanları çağıran tarafından değiştirilemez.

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
    "c4_1Version": "analysis-c4-1-venmil-entry-price-v1",
    "c4_1ProtocolHash": "...",
    "c4_2Version": "analysis-c4-2-stop-target-v1",
    "c4_2ProtocolHash": "..."
  },
  "entryResearch": { "/* doğrulanmış C4.1 raporu */": true },
  "stopTargetResearch": { "/* doğrulanmış C4.2 raporu */": true },
  "portfolio": {
    "initialCapitalUsdt": 1000,
    "equityUsdt": 1000,
    "freeCashUsdt": 1000,
    "reservedUsdt": 0,
    "openPositions": [
      { "positionId": "p-1", "reservedUsdt": 20, "symbol": "BBBUSDT" }
    ],
    "openPositionCount": 1,
    "source": "...", "version": "...",
    "eventTime": 0, "asOf": 0, "availableAt": 0
  },
  "costs": {
    "buyFeeRate": 0.001, "sellFeeRate": 0.001,
    "buySlippageRate": 0.0005, "sellSlippageRate": 0.0005,
    "source": "...", "version": "...",
    "eventTime": 0, "asOf": 0, "availableAt": 0
  },
  "filters": {
    "tickSize": 0.01, "lotSize": 0.0001, "minNotional": 5,
    "source": "...", "version": "...",
    "eventTime": 0, "asOf": 0, "availableAt": 0
  },
  "quote": {
    "symbol": "AAAUSDT", "priceUnit": "USDT", "bid": 99.99, "ask": 100,
    "source": "...", "version": "...",
    "eventTime": 0, "asOf": 0, "availableAt": 0
  },
  "depth": {
    "symbol": "AAAUSDT", "priceUnit": "USDT",
    "asks": [[100, 1], [100.1, 2]],
    "source": "...", "version": "...",
    "eventTime": 0, "asOf": 0, "availableAt": 0
  },
  "newPositionId": "opsiyonel-yeni-pozisyon-kimliği"
}
```

Giriş fiyatı, stop, hedef, alış/satış maliyetleri ve tick/lot/minNotional değerleri C4.1/C4.2 donmuş raporlarından okunur; çağıran bunları değiştiremez. Girdi `costs` ve `filters` değerleri C4.1 raporunun donmuş değerleriyle birebir eşleşmelidir (`costs_frozen_mismatch`, `filters_frozen_mismatch`).

## Kanıt, sıra ve zaman kuralları

- `scope` üç alanı dolu; `cutoff`, `scanTime`, `decisionTime` güvenli tamsayı; `scanTime <= decisionTime <= cutoff`.
- `K.experimentId`, `K.scanTime`, `K.symbol` ve varsa `scanKey` çağıran girdisiyle eşleşir; donmuş raporlardaki `K`/`scope`/sembolle uyumludur.
- `portfolio`, `costs`, `filters`, `quote` ve `depth` kanıtı `source`/`version` ve `eventTime <= asOf <= availableAt` taşır.
- `availableAt <= decisionTime`, `asOf/availableAt <= cutoff`, `asOf >= scanTime`; ihlalde `*_future_evidence`, `*_after_cutoff`, `*_time_missing`, `*_source_missing`, `*_time_order_invalid`, `*_stale_before_scan`, `*_asof_after_decision`.
- `quote` çapraz olamaz (`quote_crossed_bid_above_ask`); en iyi ask derinlikteki ilk ask ile aynı olmalıdır (`quote_depth_best_ask_conflict`); ask seviyeleri artan sıralı olmalıdır (`depth_asks_not_sorted`).
- `ohlc`, `candles`, `fillPrice`, `fill`, `fills`, `executedQty`, `fakeFill`, `futurePrice` gibi alanlar ve `usesFutureData`, `hindsight`, `lookahead` bayrakları reddedilir (`ohlc_or_future_realization_forbidden`, `future_data_forbidden`, `hindsight_forbidden`).
- `synthetic=true` sonuç `ABSTAIN` ve `SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE` ile ayrı etiketlenir; `scientificEvidence=false`.

## Portföy kanıtı

- `initialCapitalUsdt` tam olarak 1000 olmalıdır (`initial_capital_mismatch`).
- `equityUsdt`, `freeCashUsdt`, `reservedUsdt` negatif olamaz; `equityUsdt = freeCashUsdt + reservedUsdt` olmalıdır (`portfolio_equity_mismatch`).
- `openPositions` açık pozisyonların listesidir. Her kayıt tekil bir `positionId` ve pozitif `reservedUsdt` taşır; `reservedUsdt` bu kayıtların toplamına eşit olmalıdır (`portfolio_reserved_sum_mismatch`).
- Tekrarlanan `positionId` veya `newPositionId` çakışması çift rezervasyon olarak reddedilir (`duplicate_position_id`).
- 20'den fazla açık pozisyon kanıtı protokolle çelişir (`max_concurrent_positions_exceeded`). 20 açık pozisyonda yeni pozisyon açılmaz (`max_concurrent_positions_reached`).
- `openPositionCount` verilmişse liste uzunluğuyla eşleşmelidir (`portfolio_open_position_count_mismatch`).
- Yeni emir serbest nakitten ödenir; işlem sonrası serbest nakit negatif olamaz, ayrılmış bakiye `reservedUsdt + estimatedTotalCost` olur, özsermaye korunur.

## Kısıtlar ve miktar hesabı

Her kısıt tam kesirli (BigInt rasyonel) aritmetikle ayrı bir üst miktar verir:

```text
entryCostPerUnit = entryPrice * (1 + buyFeeRate + buySlippageRate)
stopProceedsPerUnit = stopPrice * (1 - sellFeeRate - sellSlippageRate)
netStopLossPerUnit = entryCostPerUnit - stopProceedsPerUnit
netTargetProfitPerUnit = targetPrice * (1 - sellFeeRate - sellSlippageRate) - entryCostPerUnit

maxQtyByOrderCostCap = 50 / entryCostPerUnit
maxQtyByRiskBudget   = 10 / netStopLossPerUnit
maxQtyByFreeCash     = freeCashUsdt / entryCostPerUnit
maxQtyByAskDepth     = sum(askQty for askPrice <= entryPrice)
maxQtyByConcurrent   = 0 if openPositions >= 20 else +sınırsız
appliedQty           = floor_to_lot(min(all maxQty))
```

- En küçük üst miktarı veren kısıt `bindingConstraint` olarak raporlanır; tüm kısıtların ham miktarları `sizing.constraints` içinde sayı ve kesin ondalık metin olarak bulunur.
- Giriş fiyatı C4.1 donmuş limit fiyatıdır (muhafazakâr araştırma fiyatı). Mevcut ask bu limitin üstündeyse giriş yapılmaz (`current_ask_above_entry_limit`).
- Ask derinliği yalnız giriş limiti altındaki ask seviyelerinden hesaplanır; likidite miktarı sınırlarsa `appliedQty` derinliğe düşer.
- Net ödül/risk kapısı: `netTargetProfitPerUnit > 0`, `netStopLossPerUnit > 0` ve `netTargetProfitPerUnit >= 2 * netStopLossPerUnit` olmalıdır; aksi halde `ABSTAIN` oluşur (`net_reward_risk_below_minimum`, `net_stop_loss_not_positive`, `net_target_profit_not_positive`).
- Giriş, stop ve hedef fiyatları tick katı olmalıdır (`*_price_not_on_tick`).
- Aşağı yuvarlama sonrası miktar şu eşitsizliklerin tümü kesin olarak doğrulanır: toplam giriş maliyeti <= 50 USDT, nominal <= 50 USDT, stop kaybı <= 10 USDT, toplam maliyet <= serbest nakit, miktar <= ask derinliği, miktar lot katı, işlem sonrası açık pozisyon <= 20, nominal >= minNotional, işlem sonrası serbest nakit >= 0, özsermaye korunur. Herhangi bir doğrulama geçmezse `post_rounding_recheck_failed` ile `ABSTAIN` olur.
- Nominal `minNotional` altındaysa veya yuvarlanmış miktar lot altında kalıyorsa kanıt geçerlidir ama uygulanabilir pozisyon yoktur: `status=OK`, `decision=NO_POSITION_CAPACITY`, `qty=0`, `capacityReasons` ilgili nedeni taşır (`below_min_notional`, `below_lot_size`, `max_concurrent_positions_reached`, `insufficient_free_cash`, `insufficient_ask_depth`).

## Stop boşluğu ve gerçekleşme uyarısı

Stop seviyesinde kayıp bütçeye göre hesaplanır, ancak bu stop fiyatından gerçekleşme garantisi değildir. Fiyat boşluğu veya yetersiz likiditede gerçekleşme, olay anındaki doğrulanmış bid-depth üzerinden oluşur; bu nedenle gerçek kayıp `riskBudgetPerTradeUsdt = 10` USDT'yi aşabilir. Rapor `sizing.stopPriceGuaranteed=false`, `sizing.gapRiskDisclosed=true` ve açıklayıcı `gapRiskNote` alanlarını taşır. Bu modül sahte fill veya garanti gerçekleşme üretmez.

## Çıktı ve API

Dışa aktarılanlar: `evaluateC5_1PositionSizing`, `evaluatePositionSizingResearch`, `evaluateC5_1`, `getC5_1Protocol`, sabitler (`ANALYSIS_C5_1_VERSION`, `ANALYSIS_C5_1_SCHEMA_VERSION`, `C5_1_PROTOCOL`, `C5_1_PROTOCOL_HASH`, `C5_1_STATUS`, `C5_1_DECISION`, `C5_1_LABELS`, `C5_1_EVIDENCE_STATUS`, `ANALYSIS_C5_1_SAFETY`).

Rapor başlıca alanlar: `version`, `schemaVersion`, `protocolVersion`, `protocolHash`, `protocol`, `safety`, `status` (`OK`/`ABSTAIN`), `decision`, `researchLabel`, `unknown`, `synthetic`, `scientificEvidence`, `evidenceStatus`, `reasons`/`issues`, `capacityReasons`, `scope`, `cutoff`, `scanTime`, `decisionTime`, `K`, `symbol`, `scanKey`, `priceUnit`, `references`, `callerClaimsTrusted`, `portfolio`, `costs`, `filters`, `quote`, `depth`, `sizing` (giriş/stop/hedef, birim maliyetler, kısıt listesi, `bindingConstraint`, `applied`, `qty`, `notional`, `estimatedTotalCost`, `netStopLossAtStop`, `riskBudgetUtilization`, işlem sonrası nakit/ayrılmış/özsermaye/açık pozisyon, `checks`, `allInequalitiesVerified`, `stopPriceGuaranteed`, `gapRiskDisclosed`, `gapRiskNote`), `order` (her zaman `null`), `canTrade=false`, `sendsRealOrders=false`, `limitations`, `evidenceHash`, `canonicalHash`.

Kanıt eksik, çelişkili, sentetik veya gelecekteyse `status=ABSTAIN`, `unknown=true`, `sizing=null`, `order=null` olur. Kanıt geçerli ve miktar uygulanabiliyorsa `status=OK`, `decision=RESEARCH_POSITION_SIZE_OK`; kanıt geçerli ama kısıtlar sıfır kapasite veriyorsa `status=OK`, `decision=NO_POSITION_CAPACITY`, `qty=0` olur.

## Testler

`tests/analysis-c5-1-position-sizing.test.cjs` şunları kapsar: donmuş C4.1/C4.2 raporlarının hash, protokol ve alan doğrulaması; 50 USDT emir maliyeti sınırı ve kesin maliyet/yuvarlama uzlaşması; geniş stop ile 10 USDT risk bütçesinin bağlayıcı olması; serbest nakit ve ayrılmış bakiye sınırı; 19/20/21 açık pozisyon davranışı; ask derinliği sınırı, minNotional altı ve ask/derinlik çelişkileri; maliyet/filtre uyuşmazlığı ve geçersiz maliyet; kaba lot yuvarlaması; yeniden hesaplanmış hash'lerle alan ve net ödül/risk tutarlılığı; tekrar/çelişkili/eksik portföy kanıtı; gelecekteki, eski, sırasız ve cutoff ihlali kanıtlar ile zaman bayrakları; sahte hash, eklenmiş `verified` ve çağıran OK beyanı; donmuş protokol/referans/scope/K/sembol/güvenli olmayan bayrak uyuşmazlıkları; eksik kanıt parçaları ve birim hatası; parametre/override/emir bayrağı reddi; sentetik sonucun ayrı etiketi.
