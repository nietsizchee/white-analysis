# AKELMA C2.3 — piyasa rejimine göre strateji değerlendirmesi

`server/analysis-c2-strategy-regime.mjs` çevrimdışı, deterministik ve salt araştırma amaçlı bir modüldür. C2.1/C2.2 rejim, volatilite, likidite ve geçiş raporlarını yeniden doğrular; bu raporları B4 audit/label realized-net kaydı, B4.6 eşit sermayeli sanal replay ve mevcut işlem günlüğü (TradeJournal) ile karar anında bilinen `K = (experimentId, scanTime, symbol)` ve `decisionTime` üzerinden eşleştirir. Strateji × rejim bazında betimsel net gerçekleşmiş P/L istatistikleri ve yalnız doğrulanmış B4.6 replay kaynağı içinde B4.5 uyumlu blok bootstrap karşılaştırmaları üretir.

Strateji seçimi, terfi, ağırlık/eşik değişikliği, model eğitimi, işlem emri, ağ, D1 yazımı, portföy, Testnet, ücretli servis ve Dark Analysis yoktur. Tüm çıktılarda `canTrade=false`, `canChangePolicy=false`, `fitsModel=false`, `optimizesStrategy=false`, `thresholdOptimization=false`, `strategySelection=false`, `strategyPromotion=false`, `strategyChange=false`, `weightChange=false`, `sendsRealOrders=false`, `realOrder=false`, `modelSelection=false`, `threshold=null`, `recommendation=null`, `winner=null`, `usesFutureData=false`, `assignsRegimeAfterOutcome=false`, `labelDerivationUsed=false`, `grossLabelsUsedForNetProfit=false`, `usesOhlcDerivedNetReturn=false`, `doubleCountsSharedTrades=false`, `syntheticTreatedAsReal=false`, `usesPaidService=false`, `networkUsed=false`, `writesD1=false` ve `researchOnly=true` sabittir.

## Sabit sürüm ve protokol

Sürüm: `analysis-c2-strategy-regime-v1`. `C2_3_PROTOCOL` ve `C2_3_PROTOCOL_HASH` sabittir; çağıran sabit eşik/bootstrap/örneklem alanlarını değiştiremez (`rule_override_forbidden`). C2.1/C2.2 sürümleri, kural/protokol hash'leri ve C1 registry parmak izi protokole bağlıdır.

| Kural | Sabit değer |
|---|---|
| Minimum örneklem | Kova başına `n >= 10` |
| Minimum bağımsız scan | Kova başına `>= 2` eşsiz karar/scan grubu |
| Minimum zaman bloğu | `4` boş olmayan blok; blok süresi `25h` gerçek UTC aralığı |
| Blok bootstrap | `10000` iterasyon, hareketli blok `L=2`, `2L=4` duyarlılık, sabit seed `20260101` |
| Minimum geçerli replica | `5000` (L ve 2L için) |
| Anlamlılık ailesi | Tüm karşılaştırma × rejim × ağırlıklandırma (`record`, `scanEqual`) × metrik (`expectancy`); Holm ve Bonferroni birlikte |
| Alpha / etki eşiği | `alpha=0.05`, `effectThreshold=0`; yön `improvement_higher` |
| Sermaye | Replay'in doğrulanmış `equalConditions.initialCapital` değeri; label/journal betimsel drawdown başlangıcı `1000 USDT` |
| Purge / embargo | Sabit `24h + 5m` (`PURGE_GAP_MS`); değerlendirme bitişi ile holdout başlangıcı arasında en az bu kadar boşluk |

## Girdi sözleşmesi

`evaluateStrategyRegime(input)` / `buildStrategyRegimeReport(input)` / `evaluateC2_3(input)` girdisi:

```js
{
  scope: { experimentId, collectionPeriod, scoreDefinitionId },
  cutoff,                       // UTC ms; tüm kaynakların cutoff'u ile kesin eşleşir
  synthetic: true | false,      // varsayılan false; rapor zinciriyle çelişemez
  protocol: {
    evaluationStartAt,          // önceden sabit UTC ms
    evaluationEndAt,            // önceden sabit UTC ms
    holdoutStartAt,             // önceden sabit UTC ms; zorunlu
    holdoutEndAt                // isteğe bağlı UTC ms
  },
  regimeReports: [ /* doğrulanmış C2.2 raporu veya { report, ...beyanlar } */ ],
  b4: {
    audit: { /* B4.1 auditSnapshot çıktısı */ },
    labels: { /* B4.2 buildLabels çıktısı */ },
    replay: { /* B4.6 runReplay çıktısı */ },
    journal: { /* TradeJournal.seed/create çıktısı: { closed: [...] } */ }
  }
}
```

`regimeReports` / `regimeRecords` / `c2_2Reports` alias'ları kabul edilir. `b4.audit`, `b4.labels`, `b4.replay`, `b4.journal` yerine kök `audit`, `labels`, `replay`, `journal` / `tradeJournal` da verilebilir. Sağlanan her kaynak kendi zinciriyle doğrulanır; kaynaklar birbirine toplanmaz ve kaynaklar arası çift sayım yapılmaz.

## C2.1/C2.2 zincir doğrulaması

- **C2.2 raporu:** `version`, `protocolVersion`, `protocolHash` (sabit `C2_2_PROTOCOL_HASH`), C2.1 sürüm/kural hash'i, C1 registry sürüm/parmak izi, `status="OK"`, `abstain=false`, kapsam (3 alan), `decisionTime` UTC saat hizalı, `cutoff` kesin eşleşmesi ve `asOf <= decisionTime` doğrulanır. `canonicalHash`, rapordan `canonicalHash` çıkarılıp kanonik JSON üzerinden SHA-256 ile yeniden hesaplanır.
- **Korunmuş C2.1 raporu:** C2.2 içindeki `c2_1` ayrıca doğrulanır; `version`, `rulesVersion`, `rulesHash`, C1 registry, `status="OK"`, geçerli rejim, kapsam, `decisionTime`, `cutoff`, `evidenceHash` ve `canonicalHash` yeniden hesaplanır. `c2_1.canonicalHash` ile gömülü hash ve `regime` eşleşmelidir.
- **Zaman kanıtı:** C2.1 altı mum serisi ve breadth bileşenlerinin gerçek `asOf`, `eventTime`, `verifiedAccessAt`, `readyAt` değerleri vardır. `eventTime <= asOf <= verifiedAccessAt <= readyAt <= decisionTime` ve tümü `<= cutoff` olmalıdır. `readyAt` ve `availableAt = max(asOf, verifiedAccessAt, readyAt, C2.2 quote/depth event time)` gerçek bileşen zamanlarından türetilir; karar anından sonra olamaz.
- **Volatilite/likidite/geçiş:** `volatilityState` ve `liquidityState` `low`/`normal`/`high` olmalı, BTC/ETH bileşenleri `valid=true` olmalı, spread kaynağı `verified_quote_not_ohlc`, depth kaynağı `verified_depth_measurement_not_ohlc` olmalıdır. `transition` `unchanged` veya `previous_to_current` biçiminde olmalı, `transitionDetail.valid=true` ve `consecutive=true` olmalıdır. Eksik depth/quote veya `unknown` durum doğrulanmış rejim sayılmaz.
- **Donmuş rejim kimliği:** Her doğrulanmış rapor için `regimeFingerprint`; sürüm/protokol hash'leri, C2.1/C2.2 `canonicalHash` değerleri, kapsam, `decisionTime`, `cutoff`, rejim, volatilite, likidite, geçiş, `readyAt`, `availableAt` ve `synthetic` alanlarından deterministik üretilir. Aynı `decisionTime` için çelişkili ikinci rapor `duplicate_regime_decision_time` ile ABSTAIN olur; birebir aynı rapor tekilleştirilir.
- **Çağıran beyanı:** `{ report, status, version, protocolHash, canonicalHash, regime, decisionTime, cutoff, readyAt, availableAt, synthetic }` sarmalayıcısındaki beyanlar gerçek yeniden hesaplanan değerlerle karşılaştırılır. Çağıranın `OK`, `verified`, hash veya `synthetic=false` beyanı tek başına kanıt sayılmaz; çelişki `regime_claim_*_mismatch` veya `synthetic_mismatch` ile ABSTAIN üretir.

## B4 kaynak zincirleri

### B4.1/B4.2 audit + label

- Audit `status="OK"`, `auditVersion="analysis-b4-audit-v1"`, `issues` boş, `snapshotId` 64 hex ve `canonicalContentSha256` ile tutarlı, `cutoff` ve `coverage.scope` kök ile eşleşen olmalıdır.
- Labels `status="OK"`, `auditStatus="OK"`, `version="analysis-b4-labels-v1"`, `snapshotId` audit ile aynı, `cutoff`/`targetRule`/`scope` uyumlu olmalıdır. `labelSnapshotId`, B4.2 tanımıyla aynı gövde (`version`, `snapshotId`, `cutoff`, `targetRule`, `labels`, `overallLabels`, `realizedNet`) üzerinden yeniden hesaplanır; uyuşmazlık `label_snapshot_hash_mismatch` olur.
- Net işlem kaynağı yalnız `realizedNet.trades` içindeki tekil, kapanmış işlemlerdir. `uniqueTradeIds`, `tradeCount` ve toplam `value`/`totalPnl`/`totalNetPnl` tutarları doğrulanır.
- **Brüt etiket yasağı:** 4h gross `G`/`Y` değerleri net işlem kârına girmez; `grossLabelsUsedForNetProfit=false`dır. Brüt alanlar değişse bile doğrulanmış zincirde net metrikler yalnız `realizedNet.trades` üzerinden hesaplanır.
- `K` ve `decisionTime` eşleşmesi: işlemin `candidateIds` değerleri label kayıtlarındaki `candidateId` → `K`/`decisionTime` haritasına bağlanır. `entryTime` ile karar zamanı eşleşmelidir; çözülemeyen, çelişkili veya `entryTime` ile uyuşmayan işlem rejim ataması almaz (`labels_decision_time_unresolved` / `labels_decision_time_mismatch`).
- `allocation="shared_multi"` veya `sharedMulti.tradeIds` içindeki işlem tek kez `shared_multi` kovasına girer; tek strateji kovalarına dağıtılmaz.

### B4.6 replay

- `replayHash` rapordan çıkarılıp yeniden hesaplanır. `version`, `status="OK"`, `offline=true`, güvenlik bayrakları, `criteria.cutoff` kesin eşleşmesi, `criteria.equalConditions` (`initialCapital`, `costProtocol="identical"`, `marketDataProtocol="identical"`) ve `comparable=true`/`comparisonStatus="comparable"` doğrulanır.
- Tüm `champion`/`challenger`/`dca`/`grid` defterleri doğrulanır: işlem sayısı, tekil trade ID, alış/satış eşleşmesi, `notional = quantity * executionPrice`, `cashFlow`, `cashAfter`, ortalama maliyetle yeniden hesaplanan `realizedPnl`, toplam fee/slippage/maliyet, kapanan işlem sayısı, nakit ve `finalEquity`/`netPnl` tutarları. Çelişki `replay_*_mismatch` / `replay_trade_chain_invalid` ile ABSTAIN olur.
- Rejim ataması işlemi açan giriş kararının `decisionTime` değeriyle yapılır; çıkış zamanı rejim ataması için kullanılmaz. Kısmi kapanışlarda net P/L ve maliyet, ilgili giriş lotuna miktar oranıyla paylaştırılır.

### Mevcut işlem günlüğü (TradeJournal)

- Yalnız `journal.closed` dizisi kullanılır; açık işlemler ve `unmatched` hesaba katılmaz.
- Her kapanmış işlemde `entry`, `entry.at` (karar anı), `time`, `symbol`, `closedAt`, `strategies`, `cost` ve `qty` yapı ve zaman sırası doğrulanır. `realized` değeri `exits[].realized` toplamıyla, `returnPct` ise `100 * realized / cost` ile karşılaştırılır. Çelişki zinciri geçersiz yapar.
- Maliyet `entry fee + exit fee` olarak yeniden hesaplanır; eksik/negatif maliyet `null` kalır, uydurulmaz. `realized=null` olan işlem `unknown_net_return` ile dışlanır ve rapor ABSTAIN olur; OHLC veya gross etiketten net getiri üretilmez.
- Birden fazla strateji içeren `entry.strategies` işlemi `shared_multi` kovasına tek kez girer; tek stratejili işlem ilgili strateji kovasına girer. Aynı ID'li birebir kopya tekilleştirilir, çelişkili kopya `journal_conflicting_duplicate_trade` olur.
- Çağıranın `verified=true` bayrağı güvenilmez; zincir yapısal olarak her zaman yeniden hesaplanır.

## Karar-anı eşleştirme ve zaman sızıntısı önleme

- Rejim yalnız giriş/karar anındaki `decisionTime` ile birebir eşleşen doğrulanmış C2.2 raporundan atanır. Daha sonraki karar zamanına, çıkış zamanına veya sonuç sonrasına ait rapor kullanılmaz; eksik rejim `missing_regime_at_decision_time` ile ABSTAIN olur.
- `readyAt` ve `availableAt` karar anından sonra olamaz (`regime_not_available_at_decision_time`). Kapsam alanları, `cutoff` ve sürüm/hash zinciri kesin eşleşmelidir.
- `useOutcomesToAssignRegime`, `assignRegimeAfterOutcome`, `lookAhead` gibi bayraklar `outcome_label_derivation_forbidden` ile ABSTAIN olur.
- Sonuç kapanışı `cutoff` sonrasındaysa `outcome_after_cutoff` ile ABSTAIN olur.

## Kronolojik purge/embargo ve holdout kilidi

Protokolde açık UTC sınırları zorunludur: `evaluationStartAt < evaluationEndAt`, `holdoutStartAt` değerlendirme sonundan sonra ve arada en az `24h + 5m` purge/embargo boşluğu bulunur; aksi halde `evaluation_window_missing` / `evaluation_window_invalid` / `holdout_boundary_missing` / `holdout_overlaps_evaluation` / `purge_gap_insufficient` ile ABSTAIN olur.

- Karar zamanı `[evaluationStartAt, evaluationEndAt)` içinde olan kayıtlar değerlendirilir.
- Karar zamanı `[holdoutStartAt, holdoutEndAt)` içinde olan veya `holdout` işaretli kayıtlar kilitlidir: değerleri okunmaz, metrik veya dışlama detayı olarak dışa aktarılmaz; yalnız `holdoutLocked` sayacı artar.
- Değerlendirme kararı alınmış fakat kapanışı/erişilebilirliği `holdoutStartAt` sonrasına sarkan kayıtlar `purged_by_embargo` olarak dışlanır.
- Pencere dışı kararlar `outsideWindow` sayılır, hesaba katılmaz.

## Strateji × rejim metrikleri

Her kaynak için `byStrategyRegime` (`strategy|regime`), ayrıca `byStrategyVolatility`, `byStrategyLiquidity`, `byStrategyTransition` tabloları üretilir. `shared_multi` işlemleri tek kez `sharedMulti.byRegime` / `byVolatility` / `byLiquidity` / `byTransition` altında raporlanır; `sharedMulti.doubleCounted=false`dır ve `uniqueObservedTradeCount = singletonTradeCount + sharedTradeCount` korunur.

Kova alanları: `n`, `independentScanCount` (eşsiz `experimentId:scanTime`; journal/replay'de karar zamanı grubu), `status` (`OK`/`ABSTAIN`), `abstainReasons` ve `metrics` (`OK` ise):

- `netRealizedPnl` (USDT; gerçekleşmiş net işlem kârı),
- `totalCost` (USDT; tüm işlemlerde maliyet biliniyorsa toplam, değilse `null`, `costStatus="unknown_no_fabrication"`),
- `winRatePct`, `wins`, `losses`, `flat`,
- `expectancy = netRealizedPnl / n` (işlem başına net USDT),
- `grossProfit`, `grossLoss`, `profitFactor = grossProfit / grossLoss` (kayıp yoksa `null`),
- `maxDrawdownUsdt`, `maxDrawdownPct`: kapanış zamanına göre sıralı kümülatif net P/L ve eşit başlangıç sermayesi üzerinden çizilen realized equity eğrisinden.

Kova `n < 10` veya `independentScanCount < 2` ise `status="ABSTAIN"`, `abstainReasons` dolu ve `metrics=null` olur; küçük örneklemden oran/expectancy/profit factor iddiası üretilmez. Hiçbir kaynakta `OK` kova yoksa rapor da `insufficient_samples` ile ABSTAIN olur.

## B4.5 uyumlu karşılaştırmalar

Karşılaştırmalar yalnız doğrulanmış B4.6 replay kaynağı içinde, aynı değerlendirme penceresi, aynı dönem, aynı eşit sermaye ve aynı maliyet/piyasa verisi protokolüyle yapılır (`equalCapital.verified=true`). Replay yoksa veya zinciri geçersizse `comparisons.status="ABSTAIN"` olur.

- Her rejim için iki strateji arasında `model - baseline` farkı `expectancy` metriğinde `record` (işlem ağırlıklı) ve `scanEqual` (scan ortalaması eşit ağırlık) ağırlıklarıyla hesaplanır.
- Gerçek UTC zaman blokları `25h` genişliğindedir; ayrı dönemler veya veri boşlukları sıkıştırılmaz, boş bloklar korunur. En az `4` boş olmayan blok ve `slotCount >= 2 * blockLength` gerekir; aksi halde `insufficient_time_blocks` ile ABSTAIN olur.
- Hareketli blok bootstrap (`L=2`, duyarlılık `2L=4`, `10000` iterasyon, sabit seed) her iki grupta da en az bir işlem ve scan bulunan geçerli replica üretmelidir; `5000` altında `insufficient_valid_replicas` ile ABSTAIN olur.
- Test tek taraflı ve merkezlenmiştir (`centered-error-one-sided-higher`). `pValue`, tüm aile (`family = all_comparisons_regimes_weightings_metrics`) için Holm ve Bonferroni ile düzeltilir; tek taraflı alt güven sınırları da aynı düzeltmelerle raporlanır. `significant`, ancak iyileşme yönü, her iki düzeltilmiş p-değeri `<= alpha` ve her iki düzeltilmiş alt sınır `> 0` ise `true` olur.
- Karşılaştırma sonucu strateji seçmez: `comparisons.strategySelection=false`, `winner=null`, `promotion=false`, `recommendation=null`; üst düzey `winner`, `threshold`, `recommendation` da `null`dır.

## Sentetik ve gerçek kanıt ayrımı

`synthetic` kökte veya protokolde boolean olarak verilir; rapor zincirindeki C2.2 `synthetic` işareti ile birebir uyuşmalıdır. Çelişki `synthetic_mismatch` ile ABSTAIN üretir ve gerçek kanıt sayılmaz. Çıktı `synthetic`, `scientificEvidence` ve `evidenceStatus` taşır:

- Sentetik: `synthetic=true`, `scientificEvidence=false`, `evidenceStatus="SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE"`.
- Gerçek, tüm sağlanan zincirler doğrulanmış ve `status="OK"`: `synthetic=false`, `scientificEvidence=true`, `evidenceStatus="VERIFIED_CHAIN_EVIDENCE"`.
- Gerçek fakat ABSTAIN / eksik zincir: `synthetic=false`, `scientificEvidence=false`, `evidenceStatus="ABSTAIN_NO_SCIENTIFIC_EVIDENCE"`.

## Çıktı ve API

Dışa aktarılanlar: `evaluateStrategyRegime`, `buildStrategyRegimeReport`, `evaluateC2_3`, `classifyStrategyRegime`, `getC2_3Protocol`, sabitler (`ANALYSIS_C2_3_VERSION`, `C2_3_PROTOCOL`, `C2_3_PROTOCOL_HASH`, `C2_3_STRATEGIES`, `C2_3_REGIMES`, `C2_3_DIMENSIONS`, `ANALYSIS_C2_3_SAFETY`).

Çıktı: `version`, `schemaVersion`, `protocolVersion`, `protocolHash`, `protocol`, C2.1/C2.2/C1/b4 sürüm bağlantıları, tüm güvenlik bayrakları, `status` (`OK`/`ABSTAIN`), `abstain`, `synthetic`, `scientificEvidence`, `evidenceStatus`, `reasons`, `scope`, `cutoff`, `boundaries`, `confirmations` (`regimeChainVerified`, `b4LabelsChainVerified`, `b4ReplayChainVerified`, `journalChainVerified`, `allSuppliedChainsVerified`, `callerClaimsTrusted=false`, `regimeAssignmentTime="entry_decision_time_only"`, `holdoutLocked=true`), `regimeRecords`, `regimeIndexCount`, `sources` (`labels`, `replay`, `journal`; her biri `status`, `chainVerified`, `chainVerification`, `counts`, `excluded`, dört boyut tablosu, `sharedMulti`, `uniqueObservedTradeCount`), `comparisons`, `outcomeLabelsUsedForRegime=false`, `grossLabelsUsedForNetProfit=false`, `usesOhlcDerivedNetReturn=false`, `doubleCountsSharedTrades=false`, `limitations`, `evidenceHash`, `canonicalHash`.

`evidenceHash` yalnız doğrulanmış rejim parmak izleri, kaynak zinciri özetleri, kaynak sayımları ve sabit protokolden üretilir; `canonicalHash` tüm deterministik raporu kapsar. Girdi dizisi sırası (rejim raporları dahil) çıktı hash'ini değiştirmez. Çıktı derin dondurulmuştur.

## Sınırlamalar

- Bu modül yatırım tavsiyesi, işlem sinyali, strateji seçimi veya politika kararı değildir.
- B4 audit/label zinciri, sağlanan raporların iç tutarlılığı ve `labelSnapshotId` yeniden hesabıyla doğrulanır; ham B2 merged verisi bu modüle verilmeden audit'in kendi B4.1 yeniden çalıştırması burada tekrarlanmaz.
- Rejim ataması piyasa genelidir (BTC/ETH + breadth); sembol bazlı rejim iddiası üretilmez. Label/journal eşleşmesi `decisionTime` ve `K` kanıtına dayanır; `K` yoksa karar zamanı/symbol/strateji çözümüne başvurulur.
- Eksik veri doldurulmaz, ileri taşınmaz veya interpolasyon yapılmaz; bilinmeyen net getiri OHLC'den üretilmez.
- Ağ, D1, ücretli servis, Testnet, portföy, gerçek emir, main, canlı site ve diğer worktree'ler bu modülden etkilenmez.

Testler `tests/analysis-c2-strategy-regime.test.cjs` dosyasındadır; mevcut C2.1, C2.2 ve diğer testler korunur.
