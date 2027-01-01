# AKELMA C4.2 — karar-anı stop-loss ve hedef fiyat araştırması

`server/analysis-c4-2-stop-target.mjs` çevrimdışı, deterministik ve salt araştırma amaçlı bir modüldür. C1 registry, C2 rejim/ATR volatilite protokolleri ve doğrulanabilir karar-anı kapalı 1h mumlarından destek/direnç ile ATR temelli önceden sabit stop/target şablonları hesaplar. Seviyeler C4.1 Venmil maksimum kabul edilebilir giriş fiyatı ve net ödül/risk doğrulamasıyla birlikte değerlendirilir. Gerçek emir üretmez; ağ, D1, portföy, Testnet, ücretli servis, canlı site veya C4.3 değiştirmez.

Kapalı mumlar yalnız seviye hesaplamak için kullanılır; gerçekleşmiş alış/satış fiyatı uydurmak için kullanılamaz (`candles.usedForRealizedFill=false`, `candles.noOhlcRealization=true`).

## Protokol ve kaynak kimliği

`C4_2_PROTOCOL` ve `C4_2_PROTOCOL_HASH` sabittir. Sağlayıcılar:

- C1 registry: `ANALYSIS_C1_REGISTRY_VERSION` (`analysis-c1-registry-v2`) ve `ANALYSIS_C1_REGISTRY_FINGERPRINT`; `atr` ve `supportResistance` kayıt tanımları (sürüm, birim, zaman dilimi, lookback, kaynak) protokole bağlanır.
- C2.1 rejim: `ANALYSIS_C2_REGIME_VERSION` ve `MARKET_REGIME_RULES_HASH`.
- C2.2 volatilite/ATR: `ANALYSIS_C2_2_VERSION` ve `C2_2_PROTOCOL_HASH`; ATR hesabı C2.2 `calculateAtr14` ile yapılır.
- C4.1 Venmil: `C4_1_PROTOCOL` ve `C4_1_PROTOCOL_HASH`; azami 50 USDT sanal sınır, R = 2 net ödül/risk ve tick/lot kuralları değiştirilmeden kullanılır.
- Kapalı mum kaynağı: `C2_2_PROTOCOL.candleSource` (`binance-klines-v1`).

Çağıran `references` bloğunda bu sürüm/parmak izi/hash değerlerini taşır. Eksiklik `references_missing` / `references_incomplete`, uyuşmazlık `c1_registry_reference_mismatch`, `c2_1_reference_mismatch`, `c2_2_reference_mismatch` ile `ABSTAIN` üretir. Çağıranın `status="OK"`, `verified=true`, `ok=true`, `canonicalHash` veya `evidenceHash` beyanı tek başına kanıt değildir; rapor `callerClaimsTrusted=false` taşır.

## Zaman dilimi, lookback ve önceden sabit şablonlar

| Kural | Sabit değer |
|---|---|
| Zaman dilimi | `1h` (`timeframeMs = 3600000`) |
| Lookback | en az `200` kapanmış 1h mum |
| ATR | son 15 kapanmış 1h mumdan 14 True Range ortalaması (`atr14`, C2.2) |
| Destek | son 11 mumun güncel hariç önceki 10 kapanmış mumunun en düşük low'u (`slice(-11,-1)`) |
| Direnç | son 21 mumun güncel hariç önceki 20 kapanmış mumunun en yüksek high'ı (`slice(-21,-1)`) |
| Gerçekçi giriş | doğrulanmış `quote.ask` |
| Şablon `atr_r2_v1` | `stop = lastClose - 1.0 * ATR14`, `target = lastClose + 3.0 * ATR14` |
| Şablon `support_resistance_atr_v1` | `stop = support - 0.25 * ATR14`, `target = resistance` |
| Tick yuvarlaması | stop ve target `floor_to_tick` (aşağı), C4.1 azami giriş sınırı `floor_to_tick` |
| Lot yuvarlaması | `floor_to_lot` (C4.1 sanal boyutlandırma) |
| Net ödül/risk | maliyet sonrası `netTargetProfit >= 2 * netStopLoss`, `netTargetProfit > 0`, `netStopLoss > 0` |
| Spot yön | yalnız uzun (alış): `stop < gerçekçi giriş < hedef` |
| Azami sanal emir | `50 USDT` (`maxOrderNotionalUsdt=50`) |
| Kanıt tazeliği | quote/depth `60000 ms` (C4.1); son kapanmış mum sınırı `asOf`tan en fazla 1 bar eski |

Şablonlar önceden sabittir; sonuçtan sonra parametre, eşik veya hedef/stop optimize edilmez. Çağıran `protocolOverrides`, `ruleOverrides`, `templateOverrides`, `stopTargetOverrides`, `target`, `stop`, `levels`, `templates`, `maxOrderNotionalUsdt` gibi alanlar gönderirse `rule_override_forbidden` ile `ABSTAIN` oluşur. `canTrade=true` veya emir bayrağı reddedilir.

Kapalı mumlar seviye hesabına girer; `lastClose` yalnız çapa fiyatıdır. Gerçekçi giriş doğrulanmış `quote.ask` değeridir. Stop, giriş ve hedef sırası ile maliyet sonrası net koşullar C4.1 çağrısıyla yeniden doğrulanır; tick yuvarlamasından ve lot yuvarlamasından sonra da kontrol edilir.

## Girdi sözleşmesi

```json
{
  "scope": { "experimentId": "...", "collectionPeriod": "...", "scoreDefinitionId": "..." },
  "cutoff": 1790000060000,
  "scanTime": 1790000000000,
  "decisionTime": 1790000030000,
  "symbol": "AAAUSDT",
  "priceUnit": "USDT",
  "K": { "experimentId": "...", "scanTime": 1790000000000, "symbol": "AAAUSDT", "scanKey": "exp:1790000000000" },
  "synthetic": false,
  "references": {
    "c1RegistryVersion": "analysis-c1-registry-v2",
    "c1RegistryFingerprint": "...",
    "c2_1Version": "analysis-c2-market-regime-v1",
    "c2_1RulesHash": "...",
    "c2_2Version": "analysis-c2-volatility-liquidity-v1",
    "c2_2ProtocolHash": "..."
  },
  "candles": {
    "symbol": "AAAUSDT",
    "timeframe": "1h",
    "priceUnit": "USDT",
    "bars": [
      { "openTime": 0, "closeTime": 3599999, "open": 100, "high": 100.5, "low": 99.5, "close": 100, "closed": true, "quoteVolume": 1000 }
    ],
    "evidence": {
      "source": "https://data-api.binance.vision/api/v3/klines",
      "version": "binance-klines-v1",
      "eventTime": 0, "asOf": 0, "availableAt": 0
    }
  },
  "costs": {
    "buyFeeRate": 0.001, "sellFeeRate": 0.001,
    "buySlippageRate": 0.0005, "sellSlippageRate": 0.0005,
    "source": "...", "version": "...", "eventTime": 0, "asOf": 0, "availableAt": 0
  },
  "filters": {
    "tickSize": 0.01, "lotSize": 0.0001, "minNotional": 5,
    "source": "...", "version": "...", "eventTime": 0, "asOf": 0, "availableAt": 0
  },
  "quote": { "symbol": "AAAUSDT", "priceUnit": "USDT", "bid": 99.99, "ask": 100, "source": "...", "version": "...", "eventTime": 0, "asOf": 0, "availableAt": 0 },
  "depth": { "symbol": "AAAUSDT", "priceUnit": "USDT", "bids": [[99.99, 2]], "asks": [[100, 1], [100.1, 2]], "source": "...", "version": "...", "eventTime": 0, "asOf": 0, "availableAt": 0 },
  "requestedNotionalUsdt": 50
}
```

## Kanıt ve zaman kuralları

- `scope` üç alanı da dolu olmalı; `cutoff`, `scanTime`, `decisionTime` güvenli tamsayı olmalı; `scanTime <= decisionTime <= cutoff` olmalı.
- `K.experimentId`, `K.scanTime`, `K.symbol` ve varsa `scanKey` çağıran girdisiyle birebir eşleşmeli.
- Her kanıt nesnesi (mum, maliyet, filtre, quote, depth) `source` ve `version` ile `eventTime <= asOf <= availableAt` taşımalıdır.
- `availableAt <= decisionTime`, `asOf/availableAt <= cutoff`; ihlalde `*_future_evidence`, `*_after_cutoff`, `*_time_missing`, `*_source_missing`, `*_time_order_invalid`.
- Mum kanıtı `scanTime` öncesine aitse `candles_stale_before_scan`; son kapanmış mum sınırı `asOf`tan 1 bardan eskiyse `candles_stale`.
- Mumlar Binance kapanış semantiğine uymalıdır: `closeTime = openTime + timeframeMs - 1`, `openTime` saat sınırına hizalı. Sıra, boşluk, çakışma ve tekrar `candle_unaligned`, `binance_close_time_semantics_mismatch`, `candle_gap`, `overlapping_bar`, `duplicate_bar` ile reddedilir.
- Her mum açıkça `closed=true` taşımalı; aksi halde `open_candle` / `closed_evidence_missing`. OHLC pozitif ve tutarlı olmalı (`candle_ohlc_invalid`).
- Gelecekteki mum (`closeTime + 1 > decisionTime` / `> asOf`) `candle_future_data` / `candle_after_asof` ile reddedilir. Kök `usesFutureData`, `hindsight` veya `lookahead` bayrakları `future_data_forbidden` / `hindsight_forbidden` üretir.
- Sembol, `priceUnit="USDT"`, quote/depth/mum/filtre/maliyet birim tutarlılığı doğrulanır; uyuşmazlık ilgili `*_symbol_mismatch`, `*_price_unit_mismatch` veya `price_unit_invalid` kodunu üretir.
- `realizedFill`, `fillPrice`, `realizedPrice`, `executionPrice`, `futurePrice` gibi alanlar `ohlc_or_future_realization_forbidden` ile reddedilir. OHLC'den gerçekleşmiş alış/satış fiyatı uydurulmaz.
- Quote çaprazlığı (`bid > ask`), quote/depth en iyi seviye uyuşmazlığı, sırasız veya yetersiz derinlik C4.1 tarafından reddedilir (`quote_crossed_bid_above_ask`, `quote_depth_best_ask_conflict`, `depth_asks_not_sorted`, `depth_insufficient`).

## Değerlendirme ve karar etiketleri

Her şablon ayrı değerlendirilir:

1. Ham stop/target kesirli aritmetikle hesaplanır.
2. Tick varsa stop ve target aşağı (`floor_to_tick`) yuvarlanır.
3. Spot geometri kontrol edilir: `stop < target`; tüm şablonlar için `stop < quote.ask < target`. Mevcut ask stop altında veya eşitse `current_price_at_or_below_stop` / `stop_not_below_entry`, hedefin altında değilse `target_not_above_entry` ile şablon `ABSTAIN` olur.
4. Seviyeler C4.1 Venmil modülüne verilir. C4.1 net hedef kazancı, net stop kaybı, maliyet sonrası sabit R = 2 koşulu, tick yuvarlaması sonrası yeniden doğrulama, max 50 USDT sanal emir, lot/minNotional ve derinlik kontrollerini uygular.
5. C4.1 mevcut ask maksimum kabul edilebilir giriş fiyatını aşarsa `WAIT` (`current_ask_above_max_entry`, `depth_vwap_above_max_entry`, `depth_level_above_max_entry`) üretir.

Rapor düzeyinde karar:

- `OK` / `RESEARCH_SETUP_OK` / `RESEARCH_SETUP_WITHIN_C4_1_LIMIT`: en az bir şablon tüm kanıt ve maliyet kontrollerinden geçti, mevcut ask C4.1 sınırı içinde. İlk `OK` şablon (`atr_r2_v1` önceliği) seçilir; `virtualOrder` yalnız araştırma boyutlandırmasıdır (`executable=false`), `order=null`.
- `WAIT` / `WAIT_CURRENT_PRICE_OUTSIDE_C4_1_LIMIT`: geçerli şablonların hiçbiri `OK` değil, en az biri mevcut fiyat C4.1 sınırı dışında olduğu için `WAIT`. Emir ve sanal boyutlandırma yoktur.
- `ABSTAIN` / `ABSTAIN_EVIDENCE_NOT_VERIFIED`: kanıt eksik/çelişkili, mum yok/geçersiz, kural ihlali, sentetik girdi veya tüm şablonlar geometri/maliyet nedeniyle geçersiz. Emir yoktur.

`synthetic=true` sonuç ayrı etiketlenir: `scientificEvidence=false`, `evidenceStatus=SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE`, `status=ABSTAIN`, emir yok.

## Çıktı ve API

Dışa aktarılanlar: `evaluateC4_2StopTarget`, `evaluateStopTargetResearch`, `evaluateC4_2`, `getC4_2Protocol`, sabitler (`ANALYSIS_C4_2_VERSION`, `ANALYSIS_C4_2_SCHEMA_VERSION`, `C4_2_PROTOCOL`, `C4_2_PROTOCOL_HASH`, `C4_2_STATUS`, `C4_2_DECISION`, `C4_2_LABELS`, `C4_2_EVIDENCE_STATUS`, `ANALYSIS_C4_2_SAFETY`).

Rapor başlıca alanlar: `version`, `schemaVersion`, `protocolVersion`, `protocolHash`, `protocol`, güvenlik bayrakları, `status`, `decision`, `researchLabel`, `synthetic`, `scientificEvidence`, `evidenceStatus`, `reasons`/`issues`, `scope`, `cutoff`, `scanTime`, `decisionTime`, `K`, `symbol`, `scanKey`, `priceUnit`, `references`, `callerClaimsTrusted`, `candles`, `market` (ATR, destek, direnç, son kapanış, lookback, birimler), `templates` (her şablon için ham/yuvarlanmış stop-hedef, net kazanç/kayıp, C4.1 limiti, durum ve nedenler), `selectedTemplate`, `target`, `stop`, `maxAcceptableEntryPrice`, `virtualOrder`, `order` (her zaman `null`), `canTrade=false`, `sendsRealOrders=false`, `limitations`, `evidenceHash`, `canonicalHash`.

C4.1 modülü ve çıktısı değiştirilmez; C4.2 yalnız C4.1 fonksiyonunu çağırır ve kendi raporunu üretir.

## Testler

`tests/analysis-c4-2-stop-target.test.cjs` şunları kapsar: deterministik ATR ve destek/direnç hesabı; pozitif iki şablon ve C4.1 limiti; tick yuvarlaması ve sonrasında net ödül/risk yeniden doğrulaması; kaba tick ile hedefin giriş üstünde kalmaması; yüksek maliyetlerin mevcut fiyatı sınır üstüne itip `WAIT` üretmesi; geçersiz maliyet oranları; mevcut ask stop altında/eşitse `ABSTAIN`; eksik kanıt parçaları; çapraz quote, quote/depth çelişkisi, sırasız/yetersiz derinlik; açık/gelecek/eski/bozuk mumlar; K/scope/references/sembol/zaman dilimi/birim uyuşmazlıkları; çağıran OK/hash beyanının tek başına kanıt olmaması; gerçekleşmiş fill uydurma reddi; protokol/şablon/emir geçersiz kılma reddi; 50 USDT sanal sınır, minNotional ve lot; sentetik sonucun ayrı etiketlenmesi; deterministik hash ve girdi değiştirmeme.
