# AKELMA C2.1 — piyasa rejimi araştırma altyapısı

`server/analysis-c2-market-regime.mjs` çevrimdışı, deterministik ve salt araştırma amaçlı bir piyasa rejimi modülüdür. BTC/ETH kapalı mumları, çoklu zaman dilimi trendi ve piyasa genişliği (breadth) üzerinden `bull`, `bear`, `sideways` veya `unknown` rejimi üretir. Ağ, D1 yazımı, portföy, Testnet, gerçek emir, ücretli servis, model fit, strateji optimizasyonu ve politika değişikliği yoktur.

Tüm çıktılarda `canTrade=false`, `canChangePolicy=false`, `fitsModel=false`, `optimizesStrategy=false`, `sendsRealOrders=false`, `fabricatesHistory=false`, `usesFutureData=false`, `usesOutcomeLabels=false`, `labelDerivationUsed=false`, `pastOutcomeUsed=false`, `outcomeInputsUsed=false`, `verifiedProfitEvidence=false`, `c1_2bProfitEvidence=false`, `usesPaidService=false`, `networkUsed=false`, `writesD1=false` ve `researchOnly=true` sabittir.

## Önceden sabitlenmiş, sürümlü ölçüm kuralları

Sürüm: `analysis-c2-market-regime-v1`. Kurallar `MARKET_REGIME_RULES` ve `MARKET_REGIME_RULES_HASH` ile sabittir; çağıran tarafından değiştirilemez. Protokolde farklı `rulesVersion` veya `ruleOverrides`/`thresholds` gibi eşik alanları verilirse sonuç `ABSTAIN` olur (`rules_version_mismatch`, `rule_override_forbidden`).

| Kural | Sabit değer |
|---|---|
| Semboller | `BTC`, `ETH` |
| Zaman dilimleri | `1h`, `4h`, `1d` (UTC hizalı) |
| Mum sayısı | Her seri için son `50` kapanmış mum; en az `50` bar |
| Trend göstergesi | `EMA(20)` ve `EMA(50)`; ilk `20` kapanışın SMA'sı tohum, sonra standart EMA |
| Trend `up` | `lastClose > EMA20 && EMA20 > EMA50` |
| Trend `down` | `lastClose < EMA20 && EMA20 < EMA50` |
| Trend `neutral` | Diğer durumlar |
| Sembol özeti | Üç zaman dilimi de `up` ise `bullish`; üçü de `down` ise `bearish`; aksi halde `neutral` |
| `bull` | BTC ve ETH `bullish` ve breadth yüzdesi `>= 55` |
| `bear` | BTC ve ETH `bearish` ve breadth yüzdesi `<= 45` |
| `sideways` | Tüm zorunlu kanıt geçerli, ortak kapsam/zaman tam ve `bull`/`bear` değil |
| `unknown` | Eksik, çelişkili, gecikmeli, gelecekteki veya doğrulanmamış kanıt |

Bu eşikler yatırım tavsiyesi veya optimize edilmiş sinyal değildir; yalnız önceden sabitlenmiş araştırma tanımıdır. `sideways` yalnız tüm BTC/ETH/breadth kanıtı geçerli olduğunda üretilir; eksik veri asla `sideways` veya nötr sayılmaz.

## Girdi sözleşmesi

`evaluateMarketRegime(input)` / `buildMarketRegimeReport(input)` girdisi:

```js
{
  scope: { experimentId, collectionPeriod, scoreDefinitionId },
  decisionTime,
  decisionTimeVerified: true,
  cutoff,
  series: [
    {
      symbol: "BTC" | "ETH",
      timeframe: "1h" | "4h" | "1d",
      bars: [{ openTime, closeTime, open, high, low, close, closed: true }],
      evidence: { ... }
    }
  ],
  breadth: { /* C1.1 registry "breadth" gözlemi */ }
}
```

- `series` altında `BTC`/`ETH` için `1h`, `4h`, `1d` olmak üzere 6 seri zorunludur. Alternatif olarak `candles.BTC["1h"]` gibi bir harita da kabul edilir; kanıt aynı sözleşmeyle verilmelidir.
- Aynı sembol/zaman dilimi için birden fazla seri `duplicate_series_*` ile `ABSTAIN` olur. Beklenmeyen sembol/zaman dilimi serileri hesaba katılmaz.
- `scope` üç alanı da zorunludur. `decisionTime` yalnız doğrulanmış girdi alanından okunur; `options.now` veya çağrı zamanı karar zamanı yerine geçmez. `decisionTimeVerified=true`, `cutoff` ve `decisionTime <= cutoff` şarttır.
- `breadth` gözlemi C1.1 kayıt sözleşmesiyle doğrulanır: `indicatorId="breadth"`, kaynak `scripts/terminal-collector.py:collect` / `terminal-collector-v1`, `breadth`/`market_breadth`/`marketBreadth` 0–1 oran (`×100`) veya açık `breadth_pct`/`breadthPct` 0–100 yüzde (`×1`). Kayıt sürümü ve parmak izi çıktıda taşınır; C1.1 registry değiştirilmez.

## B4/C1 kanıt ve zaman sözleşmesi

Her BTC/ETH serisinin `evidence` nesnesi `provenance` içerir. Zorunlu provenance alanları: `source`, `sourceVersion`, `snapshotId`, `asOf`, `experimentId`, `collectionPeriod`, `scoreDefinitionId`, `symbol`, `timeframe`. Ayrıca `snapshotVerified`, `asOfVerified`, `provenanceVerified` ve `verified` doğrulanır; yalnız bayrak veya hash yeterli değildir. Kaynak/ sürüm izinli değilse `unknown_source` / `source_version_mismatch`, provenance alanları çelişirse `provenance_conflict` olur.

İzinli mum kaynağı: `https://data-api.binance.vision/api/v3/klines` / `binance-klines-v1`. Mumlar:

- Kapanmış olmalıdır (`closed=true`; açık mum veya eksik kapanış kanıtı reddedilir).
- UTC zaman dilimine hizalı, `closeTime - openTime = timeframeMs`, artan ve boşluksuz/çakışmasız olmalıdır (`unaligned_bar`, `invalid_bar_span`, `duplicate_bar`, `overlapping_bar`, `candle_gap`).
- Geçerli pozitif OHLC ilişkileri taşımalıdır (`high >= low`, `high >= open/close`, `low <= open/close`).
- Son kapanmış mum `asOf` ve karar zincirinden sonra olmamalıdır; son mum kapanışı `eventTime`, `verifiedAccessAt` ve `readyAt` kurallarına uymalıdır.

Zaman sırası: `eventTime <= asOf <= verifiedAccessAt <= readyAt <= decisionTime`. Aynı milisaniye yalnız `sequenceVerified=true` ve `sequence < decisionSequence` kanıtıyla kabul edilir; aksi halde `simultaneous_unproven` olur. `eventTime`, `asOf`, `verifiedAccessAt` veya `readyAt` `cutoff` sonrasındaysa `evidence_after_cutoff`; karar `cutoff` sonrasındaysa `decision_after_cutoff`; `eventTime > decisionTime` ise `future_data` olur.

Ortak kapsam/zaman: tüm 6 serinin ve breadth gözleminin `experimentId`, `collectionPeriod`, `scoreDefinitionId`, `decisionTime`, `cutoff` değerleri aynı olmalı; tüm geçerli bileşenlerin `asOf` değeri eşit olmalıdır. Aksi halde `scope_mismatch`, `score_definition_mismatch`, `breadth_scope_mismatch` veya `as_of_mismatch` ile `ABSTAIN` döner.

Veri gecikmesi: Bir mum serisinin son kapanmış mumu `asOf` değerinden en fazla kendi zaman dilimi kadar (`maxCandleStalenessBars=1`) eski olabilir. Daha eski seri `stale_data` ile reddedilir. Breadth gözlemi `asOf - eventTime > 1 saat` ise `breadth_stale_data` olur. Eksik, çelişkili, gecikmeli veya doğrulanmamış herhangi bir bileşen çıktıyı `status="ABSTAIN"`, `regime="unknown"` yapar; eksik bileşenin değeri `null` kalır ve veri uydurulmaz.

## Geleceğe bakma ve sonuç etiketi yasağı

Modül yalnız kapalı mum serilerini, breadth gözlemini ve ortak kapsam/zaman kanıtını okur. Geçmiş getiri, `G`, `Y`, `realizedPnl`, sonuç etiketi, `regimeMap`, `regimeRows` veya C1.2b sonuçları rejim etiketini değiştirmez; bu alanlar hesaba ve `evidenceHash`/`canonicalHash` değerine girmez. Girdi veya protokolde sonuçtan rejim türetme bayrağı (`useOutcomeLabels`, `deriveFromOutcomes`, `regimeFromLabels` vb.) açıksa `outcome_label_derivation_forbidden` ile `ABSTAIN` olur.

C1.2b sonuçları doğrulanmış kâr kanıtı değildir. Bu modül `c1_2bProfitEvidence=false` ve `verifiedProfitEvidence=false` taşır; C1.2b çıktısını girdi olarak kullanmaz. Rejim etiketi geçmiş sonuçlardan veya gelecekteki mumlardan türetilmez; girdi sırası ve ek sonuç alanları deterministik hash'i değiştirmez.

## Çıktı ve API

Dışa aktarılanlar: `evaluateMarketRegime`, `buildMarketRegimeReport`, `classifyMarketRegime`, `getMarketRegimeRules`, `calculateEma`, sabitler (`ANALYSIS_C2_REGIME_VERSION`, `MARKET_REGIME_RULES`, `MARKET_REGIME_RULES_HASH`, `ALLOWED_MARKET_REGIMES`, `ANALYSIS_C2_REGIME_SAFETY`, zaman dilimi sabitleri).

Çıktı: `version`, `schemaVersion`, `rulesVersion`, `rulesHash`, `rules`, `c1RegistryVersion`, `c1RegistryFingerprint`, tüm güvenlik bayrakları, `status` (`OK`/`ABSTAIN`), `regime` (`bull`/`bear`/`sideways`/`unknown`), `abstain`, `reasons`, `scope`, `decisionTime`, `cutoff`, `asOf`, `components` (`btc`, `eth`, `breadth`; her zaman dilimi trendi, EMA değerleri, bar sayıları ve `barsHash` ile), `inputs`, `outcomeLabelsUsed=false`, `labelDerivationUsed=false`, `pastOutcomeUsed=false`, `outcomeInputsUsed=false`, `evidenceHash`, `canonicalHash`, Türkçe `limitations`.

`evidenceHash` yalnız normalleştirilmiş piyasa kanıtı ve sabit kurallardan üretilir; `canonicalHash` tüm deterministik raporu kapsar. Girdi sırası, seri sırası, bar sırası, sonuç etiketleri ve C1.2b alanları hash'i değiştirmez.

## Sınırlamalar

- Bu modül yatırım tavsiyesi, işlem sinyali, strateji veya politika kararı değildir.
- `bull`/`bear`/`sideways` araştırma tabakası etiketleridir; portföy, paper, Testnet veya gerçek emir akışını değiştirmez.
- Eksik veri doldurulmaz, ileri taşınmaz veya interpolasyon yapılmaz.
- C1.2b sonuçları doğrulanmış kâr kanıtı değildir; C2.1 bunları kullanmaz.
- Ağ, D1, ücretli servis, Dark Analysis, main, canlı site ve diğer worktree'ler bu modülden etkilenmez.

Testler `tests/analysis-c2-market-regime.test.cjs` dosyasındadır; mevcut C1/C2 öncesi testler korunur.
