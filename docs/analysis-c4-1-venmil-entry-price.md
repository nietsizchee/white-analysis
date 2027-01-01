# AKELMA C4.1 — Venmil maksimum kabul edilebilir giriş fiyatı

`server/analysis-c4-1-venmil-entry-price.mjs`, çevrimdışı ve deterministik bir araştırma modülüdür. Karar anındaki doğrulanabilir hedef ve stop seviyeleri ile spot alış/satış maliyetlerinden maksimum kabul edilebilir giriş fiyatını hesaplar. Gerçek emir üretmez; ağ, D1, portföy, Testnet, ücretli servis, canlı site veya C4.2'yi değiştirmez.

## Protokol ve sabitler

`C4_1_PROTOCOL` ve `C4_1_PROTOCOL_HASH` sabittir:

- azami sanal emir sınırı: 50 USDT (`maxOrderNotionalUsdt=50`);
- önceden sabit net ödül/risk oranı: R = 2;
- net hedef kazancı > 0 ve net stop kaybı > 0 zorunlu;
- güvenli tick yuvarlaması: kabul edilebilir üst sınır tick katına aşağı yuvarlanır (`floor_to_tick`);
- tick yuvarlamasından sonra net ödül/risk eşitsizliği kesirli (BigInt) aritmetikle yeniden doğrulanır;
- kanıt tazeliği: `evidenceMaxAgeMs = 60000`;
- maliyet modeli: komisyon ve kayma her biri tek kez uygulanır (`single_application_fee_and_slippage`);
- yalnız uzun (spot alış) yön.

Çağıran `protocolOverrides`, `ruleOverrides`, `costOverrides`, `netRewardRiskRatio`, `rewardRiskRatio`, `maxOrderNotionalUsdt`, `maxNotionalUsdt`, `maxVirtualOrderUsdt`, `lateThresholdChanges` gönderirse `rule_override_forbidden` ile `ABSTAIN` oluşur. Ayrıca `canTrade=true` veya emir bayrağı reddedilir. `holdout`, `ohlc`, `candles`, `fillPrice`, `futurePrice` gibi alanlar yasaktır.

## Matematiksel model (maliyetler çift sayılmaz)

Komisyon ve kayma aynı maliyet kaleminin iki kez eklenmesi anlamına gelmez; her biri formülde bir kez bulunur:

```
buyFactor  A = 1 + buyFeeRate  + buySlippageRate
sellFactor C = 1 - sellFeeRate - sellSlippageRate

netTargetProfit(E) = T * C - E * A
netStopLoss(E)     = E * A - S * C
koşul: netTargetProfit > 0, netStopLoss > 0,
       netTargetProfit >= R * netStopLoss
```

Eşitsizliği sağlayan üst sınır:

```
Emax = C * (T + R * S) / (A * (1 + R))
E_limit = floor(Emax / tickSize) * tickSize
```

Burada `T` hedef fiyat, `S` stop fiyat, `E` birim giriş fiyatıdır. `S < T` zorunludur. `E_limit` tick katının altında (sıfır tick) kalırsa `max_entry_below_tick` ile `ABSTAIN` oluşur. `E_limit` sonrası `netTargetProfit(E_limit)` ve `netStopLoss(E_limit)` yeniden hesaplanır; her ikisi de pozitif olmalı ve `netTargetProfit >= R * netStopLoss` kesin olarak sağlanmalıdır; aksi halde `net_reward_risk_recheck_failed` ile `ABSTAIN` oluşur.

Bid/ask ve derinlik iki amaçla kullanılır: (1) en iyi alış/satış teklifleri, çaprazlanmış teklif (`bid > ask`) ve sıralı emir defteri kanıtı doğrulanır, (2) 50 USDT sınırı içindeki sanal miktar için ask tarafında yeterli derinlik, her tüketilen ask seviyesinin sınırın altında kalması ve derinlik ortalamasının sınırın altında kalması kontrol edilir. Spread `quote.ask - quote.bid` ve `spreadRate = (ask - bid) / ask` olarak raporlanır; giriş ask seviyesinden gerçekleştiği için spread giriş maliyetine zaten yansır ve formülde ikinci kez eklenmez. Derinlikten çıkan ortalama fiyat da maliyet formülüne ikinci kez eklenmez; böylece çift sayım olmaz.

Sanal emir miktarı lot adımına aşağı yuvarlanır. Ölçülen `notional = qty * E_limit` ve `estimatedTotalCost = qty * E_limit * A` hem `minNotional` hem 50 USDT sınırına uymalıdır. İstenen notional 50 USDT'yi aşarsa `max_order_notional_exceeded` ile `ABSTAIN` olur.

## Girdi sözleşmesi

```json
{
  "scope": { "experimentId": "...", "collectionPeriod": "...", "scoreDefinitionId": "..." },
  "cutoff": 1790000000000,
  "scanTime": 1790000000000,
  "decisionTime": 1790000120000,
  "symbol": "AAAUSDT",
  "K": { "experimentId": "...", "scanTime": 1790000000000, "symbol": "AAAUSDT", "scanKey": "exp:1790000000000" },
  "synthetic": false,
  "costs": {
    "buyFeeRate": 0.001, "sellFeeRate": 0.001,
    "buySlippageRate": 0.0005, "sellSlippageRate": 0.0005,
    "source": "...", "version": "...", "eventTime": 0, "asOf": 0, "availableAt": 0
  },
  "filters": {
    "tickSize": 0.01, "lotSize": 0.0001, "minNotional": 5,
    "source": "...", "version": "...", "eventTime": 0, "asOf": 0, "availableAt": 0
  },
  "levels": {
    "target": { "price": 110, "basis": "verified_level", "source": "...", "version": "...", "eventTime": 0, "asOf": 0, "availableAt": 0 },
    "stop":   { "price": 95,  "basis": "verified_level", "source": "...", "version": "...", "eventTime": 0, "asOf": 0, "availableAt": 0 }
  },
  "quote": {
    "bid": 99.4, "ask": 99.5,
    "source": "...", "version": "...", "eventTime": 0, "asOf": 0, "availableAt": 0
  },
  "depth": {
    "bids": [[99.4, 2], [99.3, 5]],
    "asks": [[99.5, 0.5], [99.6, 2]],
    "source": "...", "version": "...", "eventTime": 0, "asOf": 0, "availableAt": 0
  },
  "requestedNotionalUsdt": 50
}
```

## Kanıt ve zaman kuralları

- `scope` üç alanı da dolu olmalı; `cutoff`, `scanTime`, `decisionTime` güvenli tamsayı olmalı.
- `scanTime <= decisionTime <= cutoff`; aksi halde `scan_time_after_decision` / `decision_after_cutoff`.
- `K.experimentId`, `K.scanTime`, `K.symbol` ve varsa `scanKey` çağıran girdisiyle birebir eşleşmeli.
- Her kanıt nesnesi (hedef, stop, maliyet, filtre, quote, depth) `source` ve `version` ile `eventTime <= asOf <= availableAt` taşımalıdır.
- `availableAt <= decisionTime` ve `asOf/availableAt <= cutoff`; ihlalde `*_future_evidence`, `*_after_cutoff`, `*_time_order_invalid`, `*_time_missing`, `*_source_missing`.
- Kanıt `scanTime` öncesine aitse `*_stale_before_scan`; quote/depth için `decisionTime - availableAt > 60000` veya `decisionTime - asOf > 60000` ise `quote_stale` / `depth_stale`.
- Hedef/stop `basis` zorunludur; `ohlc`, `candle`, `realized`, `future`, `fill` gibi kökenler `*_ohlc_or_future_derivation_forbidden` üretir. OHLC'den uydurulmuş gerçekleşme yoktur.
- Quote çaprazlığı (`bid > ask`) ve quote/depth en iyi seviye uyuşmazlığı çelişkili kanıttır.
- Derinlik boş, sırasız veya yetersizse `ABSTAIN`; ask tarafındaki herhangi bir tüketilen seviye veya ortalama sınırın üstündeyse `WAIT` (`depth_level_above_max_entry` / `depth_vwap_above_max_entry`) üretilir; hayali gerçekleşme yazılmaz.
- Eksik veya çelişkili kanıt `ABSTAIN` döndürür. `synthetic=true` sonuç `synthetic=true`, `scientificEvidence=false`, `evidenceStatus=SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE` ile ayrı etiketlenir ve `ABSTAIN` olur.

## Çıktı ve karar etiketleri

- `RESEARCH_LIMIT_OK` / `RESEARCH_WITHIN_MAX_ENTRY_PRICE`: kanıt doğrulandı, mevcut ask ve derinlik ortalaması sınırın altında. Yine de emir üretilmez; yalnız araştırma boyutlandırması (`virtualOrder`) raporlanır.
- `WAIT` / `WAIT_CURRENT_ASK_ABOVE_MAX_ENTRY_PRICE`: mevcut ask (veya derinlik ortalaması) maksimum kabul edilebilir giriş fiyatını aşar. Emir yok, `virtualOrder=null`.
- `ABSTAIN` / `ABSTAIN_EVIDENCE_NOT_VERIFIED`: kanıt eksik/çelişkili, kural ihlali veya sentetik girdi. Emir yok.

Rapor `status` (`OK`/`WAIT`/`ABSTAIN`), `decision`, `researchLabel`, `synthetic`, `scientificEvidence`, `evidenceStatus`, `reasons`/`issues`, `scope`, `cutoff`, `evidence`, `computation`, `maxAcceptableEntryPrice`, `virtualOrder`, `order` (her zaman `null`), güvenlik bayrakları, `evidenceHash` ve `canonicalHash` alanlarını taşır.

## Testler

`tests/analysis-c4-1-venmil-entry-price.test.cjs` şunları kapsar: deterministik maliyet hesabı ve maliyetleri çift saymama; hedef/stop pozitifliği ve net ödül/risk eşitsizliği; tick yuvarlaması ve sonrasında yeniden doğrulama; azami 50 USDT sanal emir ve minNotional/lot; mevcut ask sınırı aşınca `WAIT` ve emir olmaması; eksik/çelişkili quote/depth ve yetersiz derinlikte `ABSTAIN`; `K`/`scanTime`/`decisionTime`/`eventTime`/`asOf`/`availableAt`/`cutoff`/`scope` ve OHLC/gelecek veri sızıntısı reddi; sentetik sonucun ayrı etiketlenmesi; protokol geçersiz kılma reddi.
