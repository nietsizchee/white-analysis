# C1.1 ileri gösterge laboratuvarı — sürümlü gösterge kaydı

Bu modül yalnızca gösterge tanımlarını ve veri kanıtını doğrular. Model eğitmez, strateji optimize etmez, eşik veya politika değiştirmez ve gerçek emir göndermez. `canTrade=false` ve `canChangePolicy=false` tüm çıktılarda sabittir. Eksik tarihsel veri doldurulmaz, ileri taşınmaz ve uydurulmaz.

## Sürüm ve B3 bağlantısı

`server/analysis-c1-registry.mjs` kayıt sürümü `analysis-c1-registry-v1`dir. Kayıt, B3 `METRIC_DEFINITIONS` tanımlarını referans alır. Her giriş kendi `version` alanını ve varsa `b3MetricIds` listesini taşır. `ANALYSIS_C1_REGISTRY_FINGERPRINT`, sürüm, güvenlik bayrakları ve tüm girişlerden hesaplanan sabit SHA-256 değeridir. B3 dışı göstergeler `b3Extension=true` ile işaretlenir.

| Gösterge | Birim | Zaman dilimi | Lookback | B3 referansı |
|---|---|---|---|---|
| `rsi` | index | 15m | 14 bar | `rsi` |
| `adx` | index | 15m | 14 bar | `adx` |
| `macd` | price | 15m | 26 bar | `macdHistogram` |
| `ema21` | percent | 15m | 21 bar | `ema21DistancePct` |
| `vwap` | percent | session | 1 oturum | `vwapDistancePct` |
| `atr` | percent | 15m | 14 bar | `atrEntryPricePct` |
| `rvol5m` | ratio | 5m | 20 bar | `rvol5m` |
| `rvol15m` | ratio | 15m | 20 bar | `rvol15m` |
| `btc15m` | percent | 15m | 2 bar | `btc15mChangePct` |
| `eth15m` | percent | 15m | 2 bar | `eth15mChangePct` |
| `breadth` | percent | scan | 1 scan | `breadth` |
| `volume24h` | USDT | 1d | 1 bar | `volume24h` |
| `obv` | base_volume | 15m | 20 bar | B3 dışı uzantı |
| `realizedVolatility` | percent | 15m | 20 bar | B3 dışı uzantı |
| `supportResistance` | price | 15m | 50 bar | B3 dışı uzantı |

## Kanıt sözleşmesi

Her gözlem `indicatorId`, sayısal `value`, karar zamanı (`decisionTime`), scan kimliği veya zamanı (`scanId`/`scanTime`) ve `evidence` nesnesi taşır. `evidence` içinde `source`, `dataTime`, `unit`, `timeframe`, `lookback` ve `barsAvailable` zorunludur. Bir alan eksikse gözlem `missing_evidence` olur.

Doğrulama sırası:

1. Gösterge kayıtta olmalı (`unknown_indicator`).
2. Kanıt ve karar zamanı bulunmalı (`missing_evidence`).
3. Veri zamanı karar anından sonra olamaz (`future_data`). `observedAt` da karar anını geçemez.
4. Birim tanımdaki birimle aynı olmalı (`wrong_unit`).
5. Zaman dilimi tanımdaki değerle aynı olmalı (`wrong_timeframe`).
6. Lookback tanımdaki değere eşit olmalı (`wrong_lookback`).
7. `barsAvailable` lookback'ten küçük olamaz (`insufficient_history`). Eksik geçmiş doldurulmaz; değer `null` kalır.
8. Değer sonlu sayı olmalı ve tanımlı aralıkta olmalı (`missing_value`, `out_of_range`).

## Tekilleştirme, bağımsızlık ve varyans

- **Duplicate:** Aynı gösterge, scan, sembol ve zaman dilimi için ikinci aynı değer `duplicate` olur; bağımsız örnek sayılmaz.
- **Conflict:** Aynı anahtar için farklı değerler varsa tüm grup `conflict` olur ve kullanılamaz.
- **Bağımsızlık:** Aynı scan'deki birden çok gözlem tek bağımsız örnek sayılır. `independentSampleCount`, geçerli benzersiz scan sayısıdır.
- **Sıfır varyans:** Bir göstergenin tüm geçerli örnekleri aynıysa `zeroVariance=true` olur. Bu örnekler `usableForInference=false` ve `kullanılabilir örnek=0` sayılır.

## API

- `listIndicatorDefinitions()` / `getIndicatorDefinition(id)` / `findIndicatorsForB3Metric(metricId)`
- `getRegistrySnapshot()` — sürüm, parmak izi, güvenlik bayrakları, girişler ve sınırlamalar
- `validateIndicatorObservation(observation, options)` — tek gözlem sonucu
- `validateIndicatorObservations(observations, options)` — gözlem listesi, özet ve gösterge bazlı sayımlar

`options.decisionTime` veya `options.now` yoksa gözlemdeki `decisionTime` kullanılır.

Bu çıktılar betimsel doğrulamadır; nedensellik, gelecek performansı veya kazanma olasılığı iddia etmez. Testler `tests/analysis-c1-registry.test.cjs` dosyasındadır.
