# AKELMA C2.2 — volatilite, likidite ve rejim geçişleri

`server/analysis-c2-volatility-liquidity.mjs` çevrimdışı, deterministik ve salt araştırma amaçlı bir modüldür. C2.1 BTC/ETH trend ve breadth çıktısını doğrular ve değiştirmeden taşır; ayrıca kapanmış 1h mumlardan ATR/ATRP, gerçekleşen volatilite ve rolling quote hacmi, doğrulanmış quote'tan spread ve doğrulanmış depth ölçümünden likidite hesaplar. Çıktılar düşük/normal/yüksek volatilite, düşük/normal/yüksek likidite ve ardışık doğrulanmış geçmiş C2.1 rejim kayıtlarından `unchanged` veya `previous_to_current` geçişidir.

Ağ, D1 yazımı, portföy, Testnet, gerçek emir, ücretli servis, Dark Analysis, strateji/puan/eşik optimizasyonu yoktur. Tüm çıktılarda `canTrade=false`, `canChangePolicy=false`, `fitsModel=false`, `optimizesStrategy=false`, `thresholdOptimization=false`, `sendsRealOrders=false`, `fabricatesHistory=false`, `fabricatesTransitions=false`, `usesFutureData=false`, `usesOutcomeLabels=false`, `labelDerivationUsed=false`, `pastOutcomeUsed=false`, `outcomeInputsUsed=false`, `verifiedProfitEvidence=false`, `c1_2bProfitEvidence=false`, `usesOhlcDerivedSpread=false`, `usesOhlcDerivedDepth=false`, `syntheticTreatedAsReal=false`, `usesPaidService=false`, `networkUsed=false`, `writesD1=false`, `researchOnly=true` sabittir.

## Sabit sürüm, UTC pencere ve ölçüm protokolü

Protokol sürümü `analysis-c2-volatility-liquidity-v1`dır. `C2_2_PROTOCOL` ve `C2_2_PROTOCOL_HASH` sabittir; çağıran farklı `rulesVersion`/`version`, `ruleOverrides`, `thresholds` veya eşik/pencere alanları verirse sonuç `ABSTAIN` olur (`rules_version_mismatch`, `rule_override_forbidden`). C2.1 sürümü/kural hash'i ve C1.1 registry sürümü/parmak izi protokole bağlıdır.

| Kural | Sabit değer |
|---|---|
| Karar penceresi | UTC `1h`; `decisionTime` 1 saat sınırına hizalı olmalı (`decision_time_not_utc_window`) |
| Geçiş adımı | Ardışık geçmiş kayıtlar arası ve son geçmiş kayıttan güncel kayda fark tam `1h` |
| Minimum önceki kayıt | `1` doğrulanmış önceki C2.1 rejim kaydı (`transition_history_insufficient`) |
| Mum zaman dilimi | `1h`; en az `24` kapanmış mum |
| Mum kaynağı | `https://data-api.binance.vision/api/v3/klines` / `binance-klines-v1` |
| Quote kaynağı | `https://data-api.binance.vision/api/v3/ticker/bookTicker` / `binance-bookticker-v1` |
| Depth kaynağı | `https://data-api.binance.vision/api/v3/depth` / `binance-depth-v1` |
| ATR | Son 15 kapanmış 1h mumdan 14 True Range ortalaması (`atr14`, USDT) |
| ATRP | `atr14 / lastClose * 100` (yüzde) |
| Gerçekleşen volatilite | Son 21 kapanıştan 20 log getirinin popülasyon standart sapması × 100 (yıllıklandırılmaz; 1h getiri std yüzdesi) |
| Rolling hacim | Son 24 kapanmış 1h mumun `quoteVolume` toplamı (USDT quote) |
| Spread | Doğrulanmış quote: `askPrice - bidPrice` (USDT); `(spread / mid) * 10000` (bps) |
| Depth | Doğrulanmış depth ölçümü: `bidDepthQuote + askDepthQuote` (USDT quote), `bandPct=1` |
| Volatilite düşük | `atrPct <= 0.5 && realizedVolatilityPct <= 0.3` |
| Volatilite yüksek | `atrPct >= 1.5 || realizedVolatilityPct >= 1.0` |
| Volatilite normal | Mumlar geçerliyken düşük/yüksek olmayan |
| Likidite düşük | `spreadBps >= 10 || totalDepthQuote <= 500000 || rollingQuoteVolume24h <= 5000000` |
| Likidite yüksek | `spreadBps <= 2 && totalDepthQuote >= 5000000 && rollingQuoteVolume24h >= 50000000` |
| Likidite normal | Mum, quote ve depth geçerliyken düşük/yüksek olmayan |

Piyasa toplamı: volatilitede iki sembolden biri `high` ise `high`, ikisi de `low` ise `low`, aksi halde `normal`; likiditede iki sembolden biri `low` ise `low`, ikisi de `high` ise `high`, aksi halde `normal`. İlgili sembol geçersizse piyasa durumu `unknown` olur. Bu eşikler önceden sabit araştırma tanımlarıdır; optimum veya strateji kuralı değildir.

## Girdi sözleşmesi

`evaluateVolatilityLiquidity(input)` / `buildVolatilityLiquidityReport(input)` girdisi:

```js
{
  scope: { experimentId, collectionPeriod, scoreDefinitionId },
  decisionTime,                 // UTC 1h sınırına hizalı
  decisionTimeVerified: true,
  cutoff,
  synthetic: true | false,      // sentetik/gerçek kanıt işareti (varsayılan false)
  c2_1: { /* doğrulanmış C2.1 raporu */ },
  regimeHistory: [ /* önceki doğrulanmış C2.1 raporları */ ],
  market: {
    candles: { BTC: { symbol, timeframe: "1h", bars: [...], evidence: {...} }, ETH: { ... } },
    quotes: { BTC: { symbol, priceUnit: "USDT", bidPrice, askPrice, evidence: {...} }, ETH: { ... } },
    depths: { BTC: { symbol, unit: "USDT", bandPct: 1, bidDepthQuote, askDepthQuote, evidence: {...} }, ETH: { ... } }
  },
  protocol: { /* yalnız rulesVersion/version ve synthetic; kural override yasak */ }
}
```

`market.candles`, `market.quotes` ve `market.depths` harita veya `symbol` alanlı dizi olabilir. Her sembol için tam bir kayıt zorunludur; çift kayıt `duplicate` ile `ABSTAIN` olur. Eksiklik/çelişki `unknown`/`ABSTAIN` üretir.

## C2.1 çıktısının korunması

`c2_1` raporu güncel `decisionTime`, `scope`, `cutoff`, C2.1 sürümü, `rulesHash`, C1.1 registry sürümü/parmak izi ve C2.1 `canonicalHash` değeriyle doğrulanır. `status="OK"` olmayan veya `regime="unknown"` raporu `c2_1_status_not_ok` / `c2_1_regime_unknown` ile `ABSTAIN` olur. Doğrulanan rapor çıktıda `c2_1` olarak eksiksiz korunur; `c2_1Preserved=true`dır. Modül C2.1 modülünü veya çıktısını değiştirmez.

## B4/C1 kapsam, provenance ve zaman kanıtı

Her mum serisi, quote ve depth için `evidence` ve `evidence.provenance` zorunludur. Provenance alanları `source`, `sourceVersion`, `snapshotId`, `asOf`, `experimentId`, `collectionPeriod`, `scoreDefinitionId`, `symbol` (mumlarda ayrıca `timeframe`) taşır ve kök `scope` ile eşleşmelidir. `snapshotVerified`, `asOfVerified`, `provenanceVerified` ve `verified` doğrulanır; kaynak/sürüm izinli değilse `unknown_source` / `source_version_mismatch`, alanlar çelişirse `provenance_conflict` olur.

Zaman sırası: `eventTime <= asOf <= verifiedAccessAt <= readyAt <= decisionTime`. Aynı milisaniye yalnız `sequenceVerified=true` ve `sequence < decisionSequence` kanıtıyla kabul edilir; aksi halde `simultaneous_unproven` olur. `eventTime > decisionTime` `future_data`; `cutoff` sonrası kanıt `evidence_after_cutoff`; karar sonrası `cutoff` `decision_after_cutoff` olur.

Ortak zaman: tüm market kanıtlarının `asOf` değeri doğrulanmış C2.1 raporunun `asOf` değerine eşit olmalıdır (`*_as_of_mismatch`). Geçmiş C2.1 kayıtlarının `decisionTime - asOf` farkı güncel kayıtla aynı olmalıdır (`history_as_of_offset_mismatch`). Kapsam alanları tüm bileşenlerde ortaktır.

## Binance kapanış zamanı milisaniye semantiği

Binance kline `closeTime` aralığın son milisaniyesidir:

```text
openTime  = UTC 1h başlangıcı (openTime % 3600000 == 0)
closeTime = openTime + 3600000 - 1   (closeTime % 3600000 == 3599999)
ilk tamamen kapanmış an = closeTime + 1
```

Mumlar `closeTime = openTime + timeframeMs - 1` kuralını sağlamalıdır; sınır zamanını (`openTime + timeframeMs`) kullanan veya hizasız kayıt `binance_close_time_semantics_mismatch` / `unaligned_bar` ile reddedilir. Mumlar kronolojik, hizalı ve boşluksuz/çakışmasız olmalıdır; sonraki barın `openTime` değeri öncekinin `openTime + 1h` değerine eşittir (`candle_gap`, `duplicate_bar`, `overlapping_bar`). Her mum `closed=true` taşır; açık mum veya eksik kapanış kanıtı `open_candle` / `closed_evidence_missing` olur. `open`, `high`, `low`, `close` pozitif ve OHLC tutarlı; `quoteVolume` negatif olmayan sonlu sayı olmalıdır.

Son kapanmış mumun `closedBoundary = closeTime + 1` değeri `asOf`, `eventTime`, `verifiedAccessAt` ve `readyAt` kurallarına uymalıdır; `asOf - closedBoundary > 1h` eski mum `stale_data` olur. Gelecekteki mum (`closedBoundary > asOf`) `candle_after_asof` ile reddedilir.

## Quote, spread ve depth kuralları

- **Quote**: `bidPrice` ve `askPrice` pozitif, `priceUnit="USDT"` olmalı; `askPrice < bidPrice` çapraz quote `crossed_quote` ile `ABSTAIN` olur. Quote `eventTime` ile `asOf` arası en fazla `5 dakika` olabilir (`stale_quote`). Spread yalnız bu doğrulanmış quote'tan hesaplanır; OHLC'den spread türetilmez.
- **Depth**: `unit="USDT"`, `bandPct=1`, `bidDepthQuote`/`askDepthQuote` negatif olmayan sonlu sayılar ve toplam pozitif olmalıdır (`depth_unit_mismatch`, `depth_band_mismatch`, `depth_empty`). Depth `eventTime` ile `asOf` arası en fazla `5 dakika` olabilir (`stale_depth`). Depth yalnız açıkça doğrulanmış depth ölçümünden gelir; OHLC'den depth türetilmez.
- **Eksik depth veya spread**: Quote eksikse `*_quote_missing`, depth eksikse `*_depth_missing`; likidite durumu `unknown` olur ve genel rapor `ABSTAIN` döner. Yalnız mum varken spread/depth `null` kalır; hayali değer üretilmez.

## Rejim geçişleri

Geçiş için `regimeHistory` en az bir önceki doğrulanmış C2.1 kaydı içermelidir. Tüm geçmiş kayıtları:

- C2.1 `OK` ve `bull`/`bear`/`sideways` rejimli olmalı,
- C2.1 sürüm/kural hash'i, C1.1 registry parmak izi, `scope`, `cutoff` ve `canonicalHash` ile doğrulanmalı,
- güncel `decisionTime` öncesinde ve birbirleriyle / güncel kayıtla tam `1h` adımlı ardışık olmalı,
- çoğaltılmış, gelecekteki, boşluklu veya kapsamı uyuşmayan kayıt içermemelidir.

Son önceki rejim ile güncel rejim aynıysa `transition="unchanged"`; farklıysa `previous_to_current` (örnek `bear_to_bull`) olur. Tek güncel gözlem veya eksik/ardışık olmayan geçmişte `transition="unknown"`, `transitionDetail.valid=false` ve rapor `ABSTAIN` olur; geçiş uydurulmaz.

## Sentetik ve gerçek kanıt ayrımı

`synthetic` kökte veya protokolde boolean olarak verilir; varsayılan `false`dır. Kök ve protokol çelişirse `synthetic_conflict`, boolean değilse `synthetic_flag_invalid` ile `ABSTAIN` olur. Rapor `synthetic`, `scientificEvidence` ve `evidenceStatus` taşır:

- Sentetik: `synthetic=true`, `scientificEvidence=false`, `evidenceStatus="SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE"`.
- Gerçek ve `status="OK"`: `synthetic=false`, `scientificEvidence=true`, `evidenceStatus="VERIFIED_CHAIN_EVIDENCE"`.
- Gerçek fakat `ABSTAIN`: `synthetic=false`, `scientificEvidence=false`, `evidenceStatus="ABSTAIN_NO_SCIENTIFIC_EVIDENCE"`.

Geçmiş/güncel C2.1 kayıtlarında açık `synthetic` alanı varsa giriş işaretiyle uyuşmalıdır (`synthetic_mismatch`). Sentetik kanıt gerçek bilimsel kanıt sayılmaz ve gerçek kanıtla karıştırılmaz.

## Sonuç etiketi ve C1.2b yasağı

Geçmiş getiri, `labels`, `G`, `Y`, `realizedPnl`, sonuç etiketi, `regimeMap` veya C1.2b sonuçları hesaba ve `evidenceHash`/`canonicalHash` değerine girmez. Kök/protokolde sonuçtan rejim/geçiş türetme bayrağı açıksa `outcome_label_derivation_forbidden` ile `ABSTAIN` olur. C1.2b sonuçları doğrulanmış kâr kanıtı değildir; bu modül onları kullanmaz ve `c1_2bProfitEvidence=false`, `verifiedProfitEvidence=false` taşır.

## Çıktı ve API

Dışa aktarılanlar: `evaluateVolatilityLiquidity`, `buildVolatilityLiquidityReport`, `classifyVolatilityLiquidity`, `evaluateC2_2`, `getC2_2Protocol`, `calculateAtr14`, `calculateRealizedVolatilityPct`, `calculateRollingQuoteVolume`, sabitler (`ANALYSIS_C2_2_VERSION`, `C2_2_PROTOCOL`, `C2_2_PROTOCOL_HASH`, `C2_2_VOLATILITY_STATES`, `C2_2_LIQUIDITY_STATES`, `ANALYSIS_C2_2_SAFETY`).

Çıktı: `version`, `schemaVersion`, `protocolVersion`, `protocolHash`, `protocol`, C2.1/C1 registry bağlantıları, tüm güvenlik bayrakları, `status` (`OK`/`ABSTAIN`), `abstain`, `synthetic`, `scientificEvidence`, `evidenceStatus`, `reasons`, `scope`, `decisionTime`, `cutoff`, `asOf`, `regime`, `c2_1` (eksiksiz korunmuş C2.1 raporu), `c2_1Preserved`, `regimeHistory`, `transition`, `transitionDetail`, `volatilityState`, `liquidityState`, `volatility` (BTC/ETH ATR/ATRP, RV, rolling hacim, durum, birimler), `liquidity` (BTC/ETH quote spread, rolling hacim, depth, durum, birimler), `units`, `ruleDefinitions`, `inputs`, `evidenceHash`, `canonicalHash`, Türkçe `limitations`.

`evidenceHash` yalnız normalleştirilmiş market kanıtı, doğrulanmış C2.1/geçmiş hash'leri ve sabit protokolden üretilir; `canonicalHash` tüm deterministik raporu kapsar. Girdi sırası, seri/bar/quote/depth sırası, sonuç etiketleri ve C1.2b alanları hash'i değiştirmez.

## Sınırlamalar

- Bu modül yatırım tavsiyesi, işlem sinyali, strateji veya politika kararı değildir.
- Volatilite, likidite ve geçiş etiketleri yalnız araştırma tabakasıdır; portföy, paper, Testnet veya gerçek emir akışını değiştirmez.
- Eksik veri doldurulmaz, ileri taşınmaz veya interpolasyon yapılmaz.
- C1.2b sonuçları doğrulanmış kâr kanıtı değildir; C2.2 bunları kullanmaz.
- Ağ, D1, ücretli servis, Dark Analysis, main, canlı site ve diğer worktree'ler bu modülden etkilenmez.

Testler `tests/analysis-c2-volatility-liquidity.test.cjs` dosyasındadır; mevcut C2.1 ve diğer testler korunur.
