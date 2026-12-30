# C1.1b ileri gösterge laboratuvarı — bilimsel veri sözleşmesi

Bu modül yalnızca gösterge tanımlarını ve veri kanıtını doğrular. Model eğitmez, strateji optimize etmez, politika veya eşik değiştirmez ve gerçek emir göndermez. `canTrade=false` ve `canChangePolicy=false` tüm çıktılarda sabittir. Eksik tarihsel veri doldurulmaz, ileri taşınmaz ve uydurulmaz.

## Sürüm ve B3 referansları

`server/analysis-c1-registry.mjs` kayıt sürümü `analysis-c1-registry-v2`dır. `ANALYSIS_C1_REGISTRY_FINGERPRINT` sabit SHA-256 parmak izidir. Kayıt B3 `METRIC_DEFINITIONS` referanslarını korur: `score`, `rsi`, `adx`, `macdHistogram`, `ema21DistancePct`, `vwapDistancePct`, `rvol5m`, `rvol15m`, `atrEntryPricePct`, `btc15mChangePct`, `eth15mChangePct`, `breadth`, `volume24h`, `trend`, `patterns`, `factors`.

Her giriş `definitionScope` ile ayrılır:
- `b3-historical`: Tarihsel B3 snapshot/özellik tanımları.
- `c1-research`: C1 araştırma tanımları; `b3Historical=false`, `b3MetricIds=[]`, `researchOnly=true`. C1.2 araştırma tanımlarıyla B3 tarihsel özellikleri karıştırılmaz.

## Gerçek kaynak tanımları

| Kayıt ID | Birim | Zaman dilimi | Lookback | Kaynak / sürüm |
|---|---|---|---|---|
| `rsi` (`rsi1h`) | index | 1h | 200 bar | `web/quant.js:Quant.analyze` / `quant.js:analyze-v1`; Wilder RSI(14), snapshot `q.rsi` |
| `adx` (`adx1h`) | index | 1h | 200 bar | Quant; ADX 14, snapshot `q.adx` |
| `macd` (`macd1h`) | price | 1h | 200 bar | Quant; MACD 12/26/9 histogram, snapshot `macdHistogram` |
| `ema21` (`ema21_1h`) | price | 1h | 200 bar | Quant; EMA21, snapshot `q.ema[1]` |
| `ema21DistancePct` | percent | 1h | 21 bar | `analysis-journal-adapter.mjs:computeClosedReferenceMetrics.ema21` / adapter v1 |
| `vwap` (`vwap1h`) | price | 1h | 1 kapanmış 1h bar (UTC oturum) | adapter v1 VWAP; `sum(quoteVolume)/sum(baseVolume)` |
| `vwapDistancePct` | percent | 1h | 1 kapanmış 1h bar (UTC oturum) | adapter v1 VWAP referansı |
| `atr` (`atr1h`) | price | 1h | 200 bar | Quant; Wilder ATR(14), snapshot `q.atr` |
| `atrEntryPricePct` | percent | 1h | 200 bar | B3 türevi `ATR / entryPrice × 100` |
| `rvol5m` / `rvol15m` | ratio | 5m / 15m | 21 bar (önceki 20 + güncel kapanmış bar) | `analysis-journal-core.mjs:computeRvol` v1 |
| `btc15mChangePct` / `eth15mChangePct` | percent | 15m | 2 kapanmış bar | `analysis-journal-core.mjs:computeClosedChangePct` v1 |
| `breadth` | percent | scan | 1 scan | `terminal-collector.py:collect` v1; kaynak 0–1 oran, açık alias ile yüzdeye çevrilir |
| `volume24h` | USDT | rolling_24h | 1 ticker snapshot | `terminal-collector.py:ticker24hr.quoteVolume` v1; rolling 24h ticker, günlük kapanış değildir |
| `obv` | base_volume | 1h | 21 bar (21 fiyat + base volume) | Ham (raw) OBV; normalize edilmiş OBV ayrı kimlik gerektirir, bu tanıma karışmaz. Doğrulanmış kaynak yok; değer `null` |
| `realizedVolatility` | percent | 15m | 20 bar | Doğrulanmış kaynak yok; değer `null` |
| `supportResistance` (v2.1.0) | price | 1h | 200 bar | Quant snapshot `support`/`resistance`; mevcut Quant hesabı korunur: support 10 bar low (`slice(-11,-1)`), resistance 20 bar high (`slice(-21,-1)`); eski 11/21 metni güncellendi |

15m araştırma varyantları ayrı ID taşır: `rsi15m`, `adx15m`, `macd15m`, `ema21_15m`, `atr15m` (`researchOnly=true`, B3 referansı yok). `rsi1h` gibi alias'lar aynı kayda çözülür.

Breadth kaynak alias'ları:
- `breadth`, `market_breadth`, `marketBreadth`: 0–1 oran, `×100` yüzdeye çevrilir.
- `breadth_pct`, `breadthPct`: 0–100 açık yüzde, `×1`.

## K kimliği ve kapsam

- `K = (experimentId, scanTime, symbol)` zorunludur; eksik veya geçersizse gözlem reddedilir (`missing_identity`).
- `collectionPeriod` (scope/period), `scoreDefinitionId` ve `decisionTime` K'dan ayrıdır ve zorunludur.
- `scope.experimentId` veya batch scope K ile çelişirse `scope_mismatch` olur.

## Kanıt ve as-of sözleşmesi (B4.1/B4.2)

`evidence` içinde `source`, `sourceVersion`, `snapshotId`, `snapshotVerified`, `asOf`, `asOfVerified`, `provenanceVerified`, `verified`, `eventTime` (eski `dataTime`), `verifiedAccessAt` (eski `observedAt`), `readyAt`, `unit`, `timeframe`, `lookback`, `barsAvailable`, `closed` zorunludur. `provenance` nesnesi kaynak/sürüm/snapshot/asOf/kapsam alanlarını taşır. Kaynak, kayıttaki izinli kaynak ve sürümle eşleşmelidir; `source="anything"` `unknown_source` olur. Salt `verified` beyanı yeterli değildir.

Sıra kuralı: `eventTime <= verifiedAccessAt <= readyAt < decisionTime`. Aynı ms yalnız `sequenceVerified=true` ve `sequence < decisionSequence` kanıtıyla kabul edilir; aksi halde `simultaneous_unproven` olur. `options.now` veya `options.decisionTime` karar zamanı yerine geçmez; `decisionTime` yalnız gözlemdeki doğrulanmış alandan okunur.

Kapanmış mum kanıtı (`closed=true` / `candleClosed=true` / `status="closed"`) zorunludur. Mum türevi göstergelerde `candleCloseTime` ve `oldestBarOpenTime` gerçek lookback aralığını kapsamalıdır; `barsAvailable` lookback'ten küçük olamaz. Eksik veya bozuk kanıtta değer `null` olur.

Kategoriler ayrıdır: `valid`, `missing`, `unknown`, `invalid`, `conflict`, `duplicate`. Eksik kanıt `missing`, tanımsız gösterge/kaynak `unknown`, bozuk/gelecek/yanlış birim `invalid`, aynı K farklı kanıt/karar/değer `conflict` (karantina), aynı tam kayıt `duplicate` olur.

## Toplama, ağırlık ve istatistik

- Aynı scan'in tüm geçerli K'ları korunur; sıralamaya göre tek sembol seçilmez.
- Her geçerli gözlem scan-equal ağırlık `1/n` alır (`n`: aynı gösterge için o scan'deki geçerli K sayısı).
- `uniqueScans` betimsel sayıdır; `scanCountIsIndependenceProof=false` ve `independentSampleEvidence=false`dır. Scan sayısı bağımsız örnek kanıtı değildir.
- Gösterge başına `total`, `valid`, `coverage=valid/total`, `validToTotal`, `variance`, `mean`, `scanWeights`, `uniqueK`, `uniqueScans` raporlanır.
- Tek örnek, tek scan veya sabit değer (variance=0) `inferenceEligible=false` üretir; `zeroVariance` ayrıca işaretlenir.
- `canonicalHash`, `summary`, `indicators` ve ağırlıklar girdi sıralamasından bağımsızdır. Girdi nesneleri değiştirilmez.

## API

- `listIndicatorDefinitions()`, `getIndicatorDefinition(id)`, `findIndicatorsForB3Metric(metricId)`
- `getRegistrySnapshot()` — sürüm, parmak izi, güvenlik bayrakları, girişler, sınırlamalar
- `validateIndicatorObservation(observation, options)` — tek gözlem
- `validateIndicatorObservations(observations, options)` — rapor, canonical hash, gösterge özetleri

Testler `tests/analysis-c1-registry.test.cjs` dosyasındadır.
