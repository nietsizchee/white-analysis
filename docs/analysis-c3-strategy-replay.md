# C3.2 maliyet duyarlı kronolojik strateji yeniden oynatma (replay) değerlendirmesi

`server/analysis-c3-strategy-replay.mjs`, C3.1'in dondurulmuş 10 hipotezini ve mevcut champion stratejisini aynı piyasa verisi, aynı maliyet protokolü ve aynı doğrulama penceresi üzerinde karşılaştıran çevrimdışı, salt araştırma modülüdür. Yalnız araştırma yapar: kazanan seçmez, strateji terfi ettirmez, eşik veya parametre değiştirmez, canlı politikayı etkilemez ve işlem emri üretmez.

## Protokol ve sabitler

`C3_2_PROTOCOL` ve `C3_2_PROTOCOL_HASH` sabittir:

- `championStrategyId = "champion"`; toplam 11 bağımsız defter: 1 champion + 10 C3.1 hipotezi (`C3_2_STRATEGY_IDS`);
- her defter bağımsız ve eşit sermayelidir: `initialCapitalUsdt = 1000`;
- işlem başına azami emir notional `maxOrderNotionalUsdt = 50`, azami açık pozisyon `maxPositions = 20`;
- maliyet: iki yönlü 10 bps komisyon (`feeBuy`, `feeSell`), iki yönlü 5 bps kayma (`slippageBuy`, `slippageSell`); spread, doğrulanmış bid/ask derinliğinden gerçekleşme fiyatına yansır;
- C3.1'den devralınan icra varsayımları: 4 saat ufuk, 2×ATR stop, 2R hedef, işlem başına %1 risk, azami pozisyon notional'ı %5 (ayrıca 50 USDT tavanıyla sınırlı);
- karar-anı kanıt kuralları: `quoteMaxAgeMs = 60_000`; teklif ve gösterge kanıtı `decisionTime` ve `cutoff`'tan sonra olamaz;
- doğrulama örneklem eşikleri: `minValidationSamples = 10`, `minIndependentScans = 2`, `minTimeBlocks = 2`, blok süresi `blockHours = 25`, blok uzunluğu `blockLength = 2` (duyarlılık için 4);
- `bootstrapIterations = 10000`, `minValidReplicas = 5000`, `seed = 20260101`, `alpha = 0.05`, `effectThreshold = 0`;
- çoklu karşılaştırma yöntemleri `holm` ve `bonferroni`; aile = 10 hipotez × 2 ağırlıklandırma (`record`, `scanEqual`) = 20 test;
- `purgeGapMs = embargoMs = 24h + 5m` (B4.4a); keşif, doğrulama ve holdout sınırları arasındaki boşluklar bu değerden az olamaz;
- C1 registry sürüm/parmak izi, C2.1 rejim sürümü/kural hash'i, C3.1 sürüm/protokol hash'i ve B4 replay/folds sürümleri protokole bağlıdır.

Modül `options` parametresini yok sayar; çağıranın verdiği eşik, şablon, kural, ağırlık veya kazanan beyanı değerlendirmeyi değiştirmez. Tüm güvenlik bayrakları sabittir: `canTrade`, `canChangePolicy`, `declaresWinner`, `selectsHypothesis`, `promotesStrategy`, `strategySelection`, `strategyPromotion`, `strategyChange`, `weightChange`, `thresholdChange`, `optimizesStrategy`, `parameterOptimization`, `thresholdOptimization`, `usesFutureData`, `usesHoldoutData`, `usesOutcomeData`, `usesCallerVerifiedFlags`, `fabricatesHistory`, `syntheticTreatedAsReal`, `sendsRealOrders`, `realOrder` = `false`; `winner`, `selectedHypothesis`, `threshold`, `parameterProposal`, `recommendation` = `null`; `researchOnly = true`.

## Girdi sözleşmesi

```json
{
  "scope": { "experimentId": "...", "collectionPeriod": "...", "scoreDefinitionId": "..." },
  "cutoff": 1790000000000,
  "synthetic": false,
  "boundaries": {
    "discoveryStartAt": 0,
    "discoveryEndAt": 0,
    "validationStartAt": 0,
    "validationEndAt": 0,
    "holdoutStartAt": 0,
    "holdoutEndAt": 0
  },
  "c3_1": { "...": "C3.1 raporu (tam)" },
  "validationRegimeReports": [],
  "validationRegimeInputs": [],
  "events": []
}
```

### C3.1 raporunun yeniden doğrulanması

Çağıranın `c3_1` beyanı güvenilir sayılmaz. Modül C3.1 sürümünü, protokol hash'ini, katalog hash'ini (`templateCatalogue`), şablon kayıt defterinin geçerliliğini, kapsam/cutoff/sınır eşleşmesini, denenen aile defterini, çoklu karşılaştırma planını, güvenlik bayraklarını, her hipotezin şablon alanlarını ve `hypothesisHash` değerini, hazır durumunu, kanıt özetini, `evidenceHash` ve `canonicalHash` değerlerini bağımsız olarak yeniden hesaplar. Bir öksüz bile `c3_1_*` nedeniyle `ABSTAIN` üretir. C3.1 raporu OK değilse veya bir hipotez `HYPOTHESIS_READY_FOR_TEST` değilse değerlendirme durur.

### Doğrulama rejim zinciri

Her doğrulama rejim raporu, eşleşen ham `validationRegimeInputs` girdisiyle `evaluateMarketRegime` yeniden çağrılarak doğrulanır. `canonicalHash`, `evidenceHash`, `rulesHash`, `status`, `regime`, `decisionTime` ve `cutoff` birebir eşleşmelidir. Sürüm, C1 bağlantısı, kapsam, çıktı-etiketi kullanımı yasakları ve cutoff denetlenir. Doğrulama penceresi dışındaki rapor `validation_regime_outside_window`, kilitli holdout içindeki rapor `holdout_data_rejected`, cutoff sonrası rapor `evidence_after_cutoff`, `unknown`/ABSTAIN rejim `c2_regime_not_ok`, çelişen iki rapor `c2_regime_conflict` üretir. Ham girdi veya rapor yoksa `validation_regime_evidence_missing`.

## Keşif, doğrulama ve holdout ayrımı

Sınırlar kronolojik ve eksiksiz olmalıdır:

```text
discoveryStart < discoveryEnd < validationStart < validationEnd < holdoutStart < holdoutEnd
validationStart - discoveryEnd >= 24h + 5m
holdoutStart - validationEnd >= 24h + 5m
```

Eksik sınır, sıra hatası, yetersiz purge/embargo boşluğu ve cutoff sonrası doğrulama sınırı `ABSTAIN` üretir. Değerlendirme yalnız doğrulama penceresindeki karar-anı olaylarıyla yapılır. Keşif dönemi yalnız C3.1 hipotez kanıtıdır ve C3.2 sonucu üretmez. Holdout kilitlidir: `holdout` bayraklı, holdout penceresinde veya cutoff sonrası olaylar sayılır ve hiç işlem görmez; holdout sonuçları rapora girmez.

## Karar-anı olay kanıtı

Her olay şunları taşır: `experimentId`, `collectionPeriod`, `scoreDefinitionId`, `scanTime`, `decisionTime`, `symbol`, `regime` (beyan), `indicators` ve `quote` (order-book). Champion için `signals`/`intents`/`decisions` altında `champion` hedefli niyetler kullanılır. C3.1 hipotezleri için niyetler şablon koşullarından üretilir.

- `scanTime` zorunludur. Scan zamanı taramayı yapan karar öncesi andır; `scanTime <= decisionTime` olmalıdır. Örneğin 10:00 UTC `scanTime` ve 10:02 UTC `decisionTime` geçerlidir. Eksiklik `scan_time_missing` (unknown sayacı), gelecekteki tarama `scan_time_future` üretir. Orijinal `K = {experimentId, scanTime, symbol}` ve scan grubu `scanKey = experimentId:scanTime` korunur; işlemler bu anahtarlarla bağımsız scan ve blok hesabına girer.
- Gösterge kanıtı C1 registry'de bulunmalı, sonlu `value` taşımalı, `eventTime <= asOf <= availableAt <= decisionTime <= cutoff` ve registry kaynağıyla eşleşen `sourceVersion` vermelidir. Gelecek kanıt `indicator_future_evidence`, geçersiz/eksik/çift kanıt `indicator_evidence_invalid` üretir.
- Order-book kanıtı: `source`, `sourceVersion`, `quoteAt` (<= `decisionTime` ve <= `cutoff`, `decisionTime - quoteAt <= 60s`), doğrulanmış bid ve ask derinlik satırları (fiyat, miktar), çaprazlanmamış kitap (`bestBid < bestAsk`), `lotSize` ve `minNotional` zorunludur. Eski teklif `quote_stale`, gelecek teklif `quote_future`, eksik derinlik `quote_depth_missing` üretir. Çağıranın `verified: true` bayrağı kanıt sayılmaz.
- Gözlem `decisionTime` için doğrulanmış C2.1 rejimi olmalıdır; yoksa olay `regime_evidence_missing` (unknown) ile dışlanır. Beyan edilen rejim doğrulanmış rejimle çelişirse `regime_conflict` üretir.
- Aynı `decisionTime` ve `symbol` için aynı içerikli olay tekilleştirilir; farklı içerik `event_conflict` ile dışlanır. Doğrulama günlerinde gün boşluğu `missing_validation_day` üretir.

## İcra, fiyat ve maliyet kuralları

- Fiyat yalnız zaman damgalı doğrulanmış bid/ask derinliğinden oluşur. `depthFillPrice` emir miktarını doğru yönde (alış ask, satış bid) fiyat zamanına göre sıralı seviyelerden doldurur. Miktar yetersizse `buy_depth_insufficient` / `sell_depth_insufficient` olayı unknown sayılır ve işlem uydurulmaz. OHLC, kapanış fiyatı, mum içi çıkarım veya sentetik fiyat gerçekleşme üretmez.
- Niyet doğrulaması: geçersiz taraf `invalid_side`, geçersiz miktar `quantity_invalid`, gelecek sinyal (`availableAt > decisionTime`) unknown `future_signal`, çakışan niyet kimliği unknown `conflicting_intent_id`, lot adımına uymayan miktar `lot_step_mismatch` reddi.
- Defter mekaniği B4.6 ile aynıdır: alışta kayma sonrası komisyon ve toplam maliyet nakit azalışıdır; satışta kayma ve komisyon sonrası net hasılat nakde eklenir, ağırlıklı ortalama maliyetle gerçekleşmiş P/L hesaplanır; `order_notional_exceeded`, `min_notional_not_met`, `insufficient_cash`, `max_positions_exceeded`, `insufficient_position` redleri ayrı sayılır.
- Champion niyetleri çağırandan gelir. C3.1 hipotezleri için giriş yalnız doğrulanmış rejim izin verilen rejimlerde, tüm gerekli göstergeler geçerli ve sabit koşullar doğruysa değerlendirilir. Boyut: `riskPerTradePct` başlangıç sermayesi ve `2×ATR` stop üzerinden risk miktarı, `min(maxPositionNotionalPct × başlangıç sermayesi, 50 USDT)` notional tavanıyla sınırlanır, lot adımına aşağı yuvarlanır, `minNotional` altındaysa giriş engellenir. Çıkış ilk doğrulama olayında olur: bid <= stop, bid >= hedef veya karar zamanı giriş + 4 saat olduğunda.

## On bir bağımsız defter

`C3_2_STRATEGY_IDS` = `champion` + 10 C3.1 hipotez kimliği. Her defter kendi nakit, pozisyon, işlem, red ve unknown kayıtlarına sahiptir; 1000 USDT başlangıçla eşit sermayelidir. Aynı dönem, aynı doğrulanmış olaylar, aynı teklif/derinlik, aynı komisyon/kayma/lot/minNotional ve aynı nakit/pozisyon kuralları uygulanır. Modül 11 defterin varlığını ve eşit başlangıç sermayesini rapor başında doğrular (`equalCapitalVerified`).

## Metrikler, kapsama ve unknown

Her strateji raporu şunları içerir: `status` (`OK`/`ABSTAIN`), `abstainReasons`, `metrics` (kapanan işlem sayısı, bağımsız scan/blok, net gerçekleşmiş P/L, net getiri %, işlem başına expectancy, kazanma oranı, brüt kâr/zarar, profit factor, maksimum drawdown USDT ve %, toplam maliyet, komisyon, kayma, nihai nakit, açık pozisyon), `coverage` (sinıyal istatistikleri, değerlendirilen olay sayısı, kapanan işlem, bağımsız scan/blok, dışlanan işlemler, reddedilen niyet sayısı ve nedenleri, unknown olay sayısı ve nedenleri, açık pozisyon, yok sayılan tekrar) ve işlem/ledger listeleri.

Azami örneklem altında (`<10` işlem, `<2` bağımsız scan veya `<2` zaman bloğu), unknown icra kanıtı varsa veya `scanTime` eksikliği varsa strateji `ABSTAIN` olur. `excluded` sayaçları doğrulama dışı, cutoff sonrası, holdout ve eksik scanTime işlemlerini ayrı gösterir. `events.stats.unknown` eksik/gelecek/eski teklif, gelecek gösterge, eksik scanTime ve eksik rejim sayılarını ayrı raporlar.

## İstatistiksel karşılaştırma (B4.5 uyumlu)

Her hipotez, champion'a karşı iki ağırlıklandırmayla (`record`: işlem başına portföy ortalaması; `scanEqual`: scan ortalamalarının eşit ağırlığı) test edilir. Testler yalnız doğrulama penceresinde kapanmış işlemler ve `scanKey` gruplarıyla kurulur. `blockHours = 25` saatlik slotlarda hareketli blok bootstrap (`blockLength = 2`, duyarlılık `4`) 10000 tekrarla, sabit tohumla çalışır; geçerli replica sayısı 5000'in altındaysa test `ABSTAIN` olur.

Tek taraflı iyileşme yönü (`improvement_higher`, eşik `effectThreshold = 0`) için gözlenen fark, merkezlenmiş tek taraflı p-değeri, tek taraflı alt güven sınırı, Holm ve Bonferroni düzeltmeleri (aile boyu 20) hesaplanır. `significant` yalnız hem Holm hem Bonferroni p-değeri `alpha` altında ve alt sınır eşik üstündeyse doğru olur. Anlamlılık kazanan ilanı, seçim veya terfi değildir; `canDeclareWinner` her testte `false`, karşılaştırma çıktısında `winner = null`, `selectedHypothesis = null`, `promotion = false`, `strategySelection = false` sabittir. Sağlam test sayısı sıfırsa karşılaştırma `ABSTAIN` olur.

## Sentetik kanıt

C3.1 raporu, doğrulama rejim ham girdisi/raporu sentetikse zincir sentetik sayılır. `synthetic = true` raporda açıkça taşınır, `scientificEvidence = false`, `evidenceStatus = "SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE"` olur; sentetik kanıt gerçek bilimsel kanıt gibi raporlanmaz. Çağıranın `synthetic` bayrağı türetilen sentetik durumla çelişirse `synthetic_mismatch` ile `ABSTAIN` üretir.

## Çıktı ve API

Dışa aktarılanlar: `evaluateC3_2` (takma adlar `buildStrategyReplay`, `evaluateC3_2StrategyReplay`, `replayC3Hypotheses`, `runC3_2Evaluation`, varsayılan dışa aktarım), `getC3_2Protocol`, sabitler (`ANALYSIS_C3_2_VERSION`, `ANALYSIS_C3_2_SCHEMA_VERSION`, `C3_2_CHAMPION_ID`, `C3_2_STRATEGY_IDS`, `C3_2_PROTOCOL`, `C3_2_PROTOCOL_HASH`, `ANALYSIS_C3_2_SAFETY`).

Çıktı: `version`, `schemaVersion`, `protocolVersion`, `protocolHash`, `protocol`, tüm güvenlik bayrakları, `status` (`OK`/`ABSTAIN`), `abstain`, `synthetic`, `scientificEvidence`, `evidenceStatus`, `reasons`, `scope`, `cutoff`, `boundaries`, `confirmations`, `sources` (C3.1 raporu, doğrulama rejimi, olaylar), `equalCapital`, `methods`, `strategies` (`champion` + `hypotheses`), `hypotheses`, `comparisons`, `triedFamily`, `evidenceHash`, `limitations`, `canonicalHash`.

C3.1 şablon varsayımları (`methods.c3_1Assumptions`) ile C3.2 icra/maliyet protokolü (`methods.c3_2ExecutionProtocol`) ayrı raporlanır. Çıktı derin dondurulmuştur; girdi olay sırası ve yok sayılan çağıran seçenekleri sonucu değiştirmez.

## Testler

`tests/analysis-c3-strategy-replay.test.cjs` yedi test içerir: on bir bağımsız eşit sermayeli defter ve determinizm; C3.1 katalog/hash/kanıt ve sınır bozulmaları; 10:00 UTC `scanTime` + 10:02 UTC `decisionTime` kabulü, eksik/gelecek `scanTime` reddi ve `K`/scan grubu koruması; gelecek gösterge, eski/eksik teklif, çağıran `verified` bayrağı reddi, alım-satım derinliği yetersizliğinde hayali gerçekleşme üretilmemesi ve holdout kilidi; komisyon/spread/kayma/lot/minNotional/nakit sınırları; küçük örneklem ve yetersiz blokta `ABSTAIN`; sentetik zincirin ayrı etiketlenmesi. Mevcut C1/C2/B4 ve C3.1 testleri korunur.

## Sınırlamalar

- Bu modül çevrimdışı bir değerlendirmedir; seçim, terfi, öneri, eşik/parametre değişikliği ve gerçek emir yoktur.
- Sonuçlar yalnız sağlanan doğrulanmış olay, teklif ve gösterge kanıtı kadar kapsamlıdır; eksik veri doldurulmaz, ileri taşınmaz veya interpolasyon yapılmaz.
- Doğrulama verisi az olduğunda veya bağımsız scan/blok yetersizse karşılaştırma `ABSTAIN` olur; `OK` sonucu tek başına bilimsel yeterlilik demek değildir.
- Ağ, D1 yazımı, ücretli servis, Testnet, portföy, gerçek emir, main, canlı site ve diğer worktree'ler bu modülden etkilenmez.
