# AKELMA C4.3 — dinamik çıkış ve gerçekleşme maliyeti araştırması

`server/analysis-c4-3-dynamic-exit.mjs` çevrimdışı, deterministik ve salt araştırma modülüdür. C4.1 ve C4.2'nin donmuş giriş/hedef/stop raporlarını sürüm, protokol hash'i, kanonik hash ve alan uyumuyla doğrular; başlangıç stopu, hedef, zaman aşımı, ATR/trailing-stop ve kısmi çıkış senaryolarını birbirinden bağımsız sanal deneyler olarak değerlendirir. Gerçek emir üretmez; canlı stop, portföy, strateji veya ağırlık değiştirmez; ağ, D1, Testnet, ücretli servis, canlı site veya C5.1'e dokunmaz.

## Protokol ve donmuş C4.1/C4.2 bağı

`C4_3_PROTOCOL` ve `C4_3_PROTOCOL_HASH` sabittir:

- `c4_1Version` / `c4_1ProtocolHash`: C4.1 Venmil protokolü.
- `c4_2Version` / `c4_2ProtocolHash`: C4.2 stop/target protokolü.
- `maxOrderNotionalUsdt = 50` (C4.1'den devralınır).
- `timeoutMs = 4 saat` (`14400000`).
- `trailingAtrMult = 1` (ATR tabanlı trailing adımı).
- `partialExitFraction = 1/2`, hedefte kısmi çıkış; kalan için stop girişe (breakeven) sıkılaştırılır.
- `stopTightenOnly = true`: stop yalnız yukarı sıkılaştırılabilir; gevşetilemez.
- `stopRounding = "floor_to_tick"`, `qtyRounding = "floor_to_lot"`, `minNotionalRequired = true`.
- Maliyet modeli: satış komisyonu ve kayması bid-depth VWAP üzerine bir kez uygulanır; spread bid fiyatında zaten yansır ve ikinci kez eklenmez.

Girdi `references` alanında C4.1/C4.2 sürüm ve protokol hash'lerini taşır; eksik/uyuşmazlık `references_missing`, `references_incomplete`, `c4_1_reference_mismatch`, `c4_2_reference_mismatch` üretir. `entryResearch` (C4.1 raporu) ve `stopTargetResearch` (C4.2 raporu) için kanonik hash yeniden hesaplanır; sahte hash veya sonradan eklenmiş `verified`/`ok` alanı `entry_research_hash_mismatch` / `stop_target_research_hash_mismatch` ile reddedilir. Çağıranın kök seviyesindeki `status="OK"`, `verified`, `ok`, `canonicalHash`, `evidenceHash` beyanları tek başına kanıt değildir; rapor `callerClaimsTrusted=false` taşır.

Frozen uyum kontrolleri: her iki raporun `OK` durumu, `scope`/`K`/`sembol`/`synthetic` uyumu, karar ve cutoff sıralaması, C4.1 `virtualOrder` araştırma kuralları ve 50 USDT sınırı, C4.2 seçili şablonunun `OK` olması, C4.2 seçili şablonundaki C4.1 `evidenceHash`'inin C4.1 raporuyla aynı olması, C4.1 ve C4.2 hedef/stop fiyatlarının eşleşmesi. Uyuşmazlıkta `frozen_scope_mismatch`, `frozen_k_mismatch`, `frozen_symbol_mismatch`, `frozen_entry_evidence_hash_mismatch`, `frozen_target_mismatch`, `frozen_stop_mismatch` gibi nedenlerle `ABSTAIN` oluşur.

## Girdi sözleşmesi

```json
{
  "scope": { "experimentId": "...", "collectionPeriod": "...", "scoreDefinitionId": "..." },
  "cutoff": 1790025900000,
  "scanTime": 1790000000000,
  "decisionTime": 1790025630000,
  "symbol": "AAAUSDT",
  "priceUnit": "USDT",
  "K": { "experimentId": "...", "scanTime": 1790000000000, "symbol": "AAAUSDT", "scanKey": "exp:1790000000000" },
  "synthetic": false,
  "references": {
    "c4_1Version": "analysis-c4-1-venmil-entry-price-v1",
    "c4_1ProtocolHash": "...",
    "c4_2Version": "analysis-c4-2-stop-target-v1",
    "c4_2ProtocolHash": "..."
  },
  "entryResearch": { "/* doğrulanmış C4.1 raporu */": true },
  "stopTargetResearch": { "/* doğrulanmış C4.2 raporu */": true },
  "position": {
    "openedAt": 1790000030000,
    "source": "...", "version": "...",
    "eventTime": 0, "asOf": 0, "availableAt": 0
  },
  "exitCosts": {
    "sellFeeRate": 0.001, "sellSlippageRate": 0.0005,
    "source": "...", "version": "...", "eventTime": 0, "asOf": 0, "availableAt": 0
  },
  "filters": {
    "tickSize": 0.01, "lotSize": 0.0001, "minNotional": 5,
    "source": "...", "version": "...", "eventTime": 0, "asOf": 0, "availableAt": 0
  },
  "events": [
    {
      "eventId": "e1",
      "quote": { "symbol": "AAAUSDT", "priceUnit": "USDT", "bid": 103.2, "ask": 103.3, "source": "...", "version": "...", "eventTime": 0, "asOf": 0, "availableAt": 0 },
      "depth": { "symbol": "AAAUSDT", "priceUnit": "USDT", "bids": [[103.2, 10]], "source": "...", "version": "...", "eventTime": 0, "asOf": 0, "availableAt": 0 }
    }
  ]
}
```

Konum bilgisi (giriş fiyatı, miktar, ilk stop, hedef, ATR) doğrudan C4.1/C4.2 donmuş raporlarından okunur; çağıran bunları `target`/`stop` alanlarıyla değiştiremez.

## Kanıt, sıra ve zaman kuralları

- `scope` üç alanı dolu; `cutoff`, `scanTime`, `decisionTime` güvenli tamsayı; `scanTime <= decisionTime <= cutoff`.
- `K.experimentId`, `K.scanTime`, `K.symbol` ve varsa `scanKey` çağıran girdisiyle eşleşir; frozen raporlardaki `K`/`scope`/sembolle uyumludur.
- `position`, `exitCosts`, `filters`, her olayın `quote` ve `depth` kanıtı `source`/`version` ve `eventTime <= asOf <= availableAt` taşır.
- `availableAt <= decisionTime`, `asOf/availableAt <= cutoff`, `asOf >= scanTime`; ihlalde `*_future_evidence`, `*_after_cutoff`, `*_time_missing`, `*_source_missing`, `*_time_order_invalid`, `*_stale_before_scan`.
- Konum durumu: `openedAt` zorunlu; `position.availableAt <= openedAt`, `openedAt >= C4.1 karar zamanı` ve `openedAt <= decisionTime` olmalı.
- Olaylar `eventId` ile tekildir; `asOf` kesin artan sırada olmalıdır: tekrar `duplicate_event_id` / `duplicate_event_time`, ters sıra `event_out_of_order`, konum açılışı öncesi `event_before_position_open`, karar sonrası `event_after_decision`.
- Olay quote/depth zamanı eşit olmalı (`event_quote_depth_asof_mismatch`), en iyi bid derinliği quote bid ile aynı olmalı (`event_quote_depth_best_bid_conflict`), bid seviyeleri azalan sıralı olmalı (`event_bids_not_sorted`), quote çapraz olamaz (`event_quote_crossed_bid_above_ask`).
- `ohlc`, `candles`, `futureOhlc`, `futureBars`, `futurePrice`, `fillPrice` gibi alanlar ve `usesFutureData`, `hindsight`, `lookahead` bayrakları `future_data_forbidden`, `hindsight_forbidden`, `ohlc_or_future_realization_forbidden` ile reddedilir.
- `protocolOverrides`, `scenarioOverrides`, `exitOverrides`, `trailingOverrides`, `parameterChanges`, `target`, `stop`, `trailingAtrMult`, `timeoutMs`, `partialFraction`, `scenarios` gibi sonuç/parametre değiştirme alanları `rule_override_forbidden`; `canTrade=true` veya emir bayrağı `caller_order_flag_forbidden` üretir.
- `synthetic=true` sonuç `ABSTAIN` ve `SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE` ile ayrı etiketlenir; `scientificEvidence=false`.

## Bağımsız senaryolar

Her senaryo aynı doğrulanmış konum ve olay listesinden bağımsız başlar; biri diğerini etkilemez.

| Senaryo ID | Kural |
|---|---|
| `baseline_stop_target_v1` | İlk stop ve hedef; trailing, zaman aşımı, kısmi yok. |
| `timeout_exit_v1` | İlk stop/hedef + `timeoutMs=4h`; stop/hedef tetiklenmezse ilk timeout olayında çıkış. |
| `atr_trailing_stop_v1` | `stop = max(currentStop, floor_to_tick(highestBid - 1 * ATR14))`; hedef sabit; stop yalnız yukarı sıkılaşır. |
| `partial_exit_v1` | Hedef tetiklenince ilk miktarın `1/2`'si (lot'a aşağı yuvarlanır) kısmi çıkış; stop girişe (breakeven) sıkılaştırılır; kalan miktar stop veya `4h` timeout ile çıkar. |

Tetikleme kuralları: stop `event.quote.bid <= currentStop`, hedef `event.quote.bid >= target`, timeout `event.asOf >= openedAt + timeoutMs`. Trailing güncellemesi tetiklemeden önce yapılır; aday stop mevcut stop'tan küçük veya eşitse stop değişmez (`stopHistory` içinde `unchanged` kaydı). Kısmi çıkıştan sonra hedef tekrar tetiklenmez; kalan miktar yalnız stop veya timeout ile çıkar. Aynı olay/eylem için ikinci fill üretilmez (`duplicate_fill_forbidden`).

## Tetikleme ile gerçekleşme ayrımı ve maliyet

Tetiklenme yalnız seviye karşılaştırmasıdır; gerçekleşme olay anındaki doğrulanmış bid-depth üzerinden yürütülür:

```text
fill VWAP = sum(consumedBidPrice * consumedQty) / sum(consumedQty)
grossProceeds = sum(consumedBidPrice * consumedQty)
netProceeds = grossProceeds * (1 - sellFeeRate - sellSlippageRate)
entryCostPerUnit = entryPrice * (1 + buyFeeRate + buySlippageRate)   // C4.1 donmuş maliyetler
netRealizedPnl(fill) = netProceeds - filledQty * entryCostPerUnit
```

- Stop/hedef fiyatı fill fiyatı olarak kullanılmaz. Fiyat boşluğunda (gap) gerçekleşme olay bid-depth VWAP'ıdır; örneğin stop 99 iken bid 98.8 ise fill 98.8'dir.
- Bid-depth talep edilen miktar için yetersizse fill üretilmez; senaryo `ABSTAIN`, `unknown=true`, `netRealizedPnl=null` olur (`exit_depth_insufficient`). Stop/hedef fiyatından hayali fill yazılmaz.
- Gerçekleşme notional'ı `minNotional` altındaysa `exit_below_min_notional` ile `ABSTAIN`/unknown olur. Kısmi miktar lot adımına aşağı yuvarlanır; sıfır kalırsa `partial_qty_below_lot`.
- Spread `ask - bid` raporlanır; satış bid-depth'te gerçekleştiği için maliyet formülüne ikinci kez eklenmez.
- Kısmi çıkışta satılan miktar, kalan miktar, kalan maliyet tabanı (`remainingQty * entryCostPerUnit`) ve gerçekleşen net P/L ayrı raporlanır; toplam net P/L tüm fill'lerin tekil toplamıdır ve çift sayılmaz.
- `remainingQty > 0` ise senaryo `PARTIALLY_REALIZED` (kısmi fill varsa) veya `OPEN` (hiç fill yoksa) olur. Tüm miktar kapanırsa `REALIZED`.

## Çıktı ve API

Dışa aktarılanlar: `evaluateC4_3DynamicExit`, `evaluateDynamicExitResearch`, `evaluateC4_3`, `getC4_3Protocol`, sabitler (`ANALYSIS_C4_3_VERSION`, `ANALYSIS_C4_3_SCHEMA_VERSION`, `C4_3_PROTOCOL`, `C4_3_PROTOCOL_HASH`, `C4_3_STATUS`, `C4_3_DECISION`, `C4_3_LABELS`, `C4_3_SCENARIO_STATUS`, `C4_3_EVIDENCE_STATUS`, `ANALYSIS_C4_3_SAFETY`).

Rapor başlıca alanlar: `version`, `schemaVersion`, `protocolVersion`, `protocolHash`, `protocol`, güvenlik bayrakları, `status` (`OK`/`ABSTAIN`), `decision`, `researchLabel`, `unknown`, `synthetic`, `scientificEvidence`, `evidenceStatus`, `reasons`/`issues`, `scope`, `cutoff`, `scanTime`, `decisionTime`, `K`, `symbol`, `scanKey`, `priceUnit`, `references`, `callerClaimsTrusted`, `position` (giriş, miktar, ilk stop, hedef, ATR, frozen rapor hash'leri), `exitCosts`, `filters`, `events`, `scenarios` (her senaryo için `status`, `unknown`, `fills`, `stopHistory`, `remainingQty`, `remainingCostBasis`, `netRealizedPnl`, `attemptedExit`, `finalStop`, `stopTightenOnly`), `unknownScenarios`, `order` (her zaman `null`), `canTrade=false`, `sendsRealOrders=false`, `limitations`, `evidenceHash`, `canonicalHash`.

Herhangi bir senaryoda bilinmeyen gerçekleşme (yetersiz depth, minNotional, lot) varsa rapor `ABSTAIN`, `unknown=true` olur ve `reasons` ilgili nedeni taşır; hiçbir senaryoda bilinmeyen yoksa rapor `OK` ve `unknown=false` olur (bazı senaryolar `OPEN` kalabilir).

## Testler

`tests/analysis-c4-3-dynamic-exit.test.cjs` şunları kapsar: donmuş C4.1/C4.2 raporlarının hash ve alan doğrulaması; deterministik pozitif hedef gerçekleşmesi ve bid VWAP; stop/hedef gap'lerinde nominal seviyeden hayali fill olmaması; trailing stop'un yalnız yukarı sıkılaşması ve düşük bid sonrası gevşememesi; kısmi çıkış, breakeven stop, kalan miktar ve net P/L uzlaşması; kısmi kalan açık pozisyon; timeout çıkışı; yetersiz bid-depth ve minNotional altında `ABSTAIN`/unknown; maliyet formülü ve geçersiz maliyetler; tekrar/çelişki/sırasız olaylar; gelecek olay/konum/kök bayrakları; sahte hash/verified ve çağıran OK beyanı; frozen C4.1/C4.2 uyuşmazlıkları; referans/K/scope/birim/eksik kanıt; parametre/override/emir bayrağı reddi; sentetik sonucun ayrı etiketi; tetiklenmeyen olaylarda tüm senaryoların `OPEN` kalması.
