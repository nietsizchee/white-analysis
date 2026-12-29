# B4.7 prequential gölge öğrenme

`server/analysis-b4-shadow.mjs`, saf, offline ve deterministik bir gölge öğrenme defteri yayımlar. Ağ, D1, cron, Worker, portföy, Testnet/Futures, canlı site, yayın veya gerçek emir içermez. Tüm çıktılar dondurulmuştur; `canTrade=false`, `canChangePolicy=false`, `realOrder=false` ve `modelSelection=false` her zaman korunur.

## Dışa açılan API

- `createShadowLedger(initialEvents, options)`: boş veya başlangıç olaylarıyla immutable defter üretir.
- `appendShadowEvents(ledger, events, options)`: olayları ekler; eski defteri değiştirmez.
- `runShadowLearning(input, protocol)`: defter, olaylar veya checkpoint üzerinden rapor üretir.
- `runPeriodicShadowCycle(state, cycle)`: periyodik çalışma ve checkpoint sözleşmesini uygular.
- `restoreShadowCheckpoint(checkpoint)`: hash doğrulaması sonrası defteri döndürür; bozuksa `null` döner.

`input` doğrudan olay dizisi ya da `{ events?, ledger?, checkpoint?, evidence? }` olabilir. `events` ile `ledger` birlikte verilirse olaylar deftere idempotent eklenir.

## Protocol

Zorunlu alanlar:

- `experimentId` ve `collectionPeriod` (veya `scope.experimentId`, `scope.collectionPeriod`);
- `now` veya `runAt` UTC milisaniye/ISO zamanı;
- isteğe bağlı `minEvaluations` (varsayılan `2`), `period`, `nextPeriod`, `holdout` aralığı, `runId`.

`period` ve `nextPeriod` sırası `period.endAt <= nextPeriod.startAt` olmalıdır. Eksik kapsam, geçersiz zaman veya çakışan dönem protokolü sonucu `ABSTAIN` yapar.

## Olay türleri ve kimlikler

Her olay `eventId`, `eventType`, `experimentId`, `collectionPeriod`, `scope` ve `scopeVerified:true` taşır.

### Prediction

Karar anında donmuş olasılık tahminini kaydeder. `K = [experimentId, decisionTime, symbol]` pooled kimliğidir; ufuk her zaman `4` saattir.

Zorunlu provenance:

- feature: `featureId`, `featureEventAt <= featureAvailableAt <= decisionTime`, `featureVerified:true`;
- score: `scoreDefinitionId`, sonlu `score`, `scoreVerified:true`;
- model: `modelId` (`M0`, `M0-R`, `M1`), `modelVersion`, `modelHash`, `modelVerified:true`;
- policy: `policyId`, `policyVersion`, `policyHash`, `policyVerified:true`;
- snapshot: `snapshotId`, `asOf <= decisionTime`, `snapshotVerified:true`;
- olasılık: `0..1` arasında sonlu `probability`;
- scope: olay scope'u protokol scope'uyla eşleşmelidir.

`revision` varsayılan `1`dir. `revision > 1` ise `supersedesId`, aynı `K + modelId` için önceki revision'ın `eventId`'si olmalıdır.

### Label

4h etiketi yalnız `endAt = decisionTime + 4h` ve `availableAt >= endAt` koşuluyla kabul edilir. `observedAt` varsa `endAt <= observedAt <= availableAt` olmalıdır. `status: "valid"` veya `labelValid:true`, `Y` boolean, sonlu `G`, `labelVerified:true`, `snapshotVerified:true` ve önceki kabul edilmiş tahminle eşleşen `snapshotId` gerekir. Düzeltme etiketleri de yeni revision açar.

Etiket yalnız ilgili tahmin defterde kabul edildikten sonra eklenebilir; aksi halde `prediction_missing` karantinası oluşur.

### Risk veto

`at`, `reason`, `active` alanlarıyla risk motoru veto kaydı ekler. `at <= now` ve `active:true` olan veto, yeniden eğitim adayını `VETOED` yapar. Gelecekteki veto raporlanır ama adayı kilitlemez. Risk motoru yetkisi her zaman korunur.

## Immutable defter, duplicate ve conflict

- Aynı `eventId` ve aynı içerik duplicate sayılır ve idempotent yok sayılır.
- Aynı mantıksal kimlik (`eventType`, `K`, `modelId`/revision) ve aynı içerik farklı `eventId` ile gelirse yine duplicate sayılır.
- Aynı `eventId` farklı içerikle gelirse `event_id_conflict` olarak karantinaya alınır.
- Aynı mantıksal kimlik farklı içerikle gelirse `identity_conflict` olarak karantinaya alınır.
- Geçersiz olaylar `invalid`, holdout olayları `holdout` kategorisinde karantinaya alınır.
- Karantinadaki kayıtlar değerlendirmeye girmez; eski kabul edilmiş tahmin değişmez.
- Düzeltme yeni revision'dır; eski tahmin ve etiket kayıtları defterde aynen kalır.

## Fail-closed kontroller

Aşağıdaki durumlar olayı karantinaya alır veya sonucu `ABSTAIN` yapar:

- eksik/doğrulanmamış feature, score, model, policy, snapshot veya scope kimliği;
- yanlış veya çakışan scope;
- gelecek feature (`featureAvailableAt > decisionTime`), gelecek `asOf`;
- `featureEventAt > featureAvailableAt`;
- `endAt` uyuşmazlığı, `availableAt < endAt`, `observedAt` sıra ihlali;
- geçersiz olasılık, geçersiz model/ufuk/zaman;
- `supersedesId` hatası veya eksik önceki revision;
- etiketin tahminin snapshot'ıyla eşleşmemesi;
- `now` öncesinde olgunlaşmamış etiket (pending) veya gelecek tahmin;
- geçersiz checkpoint, bozuk ledger, `runId` çakışması.

## Değerlendirme ve metrikler

Her `K` için en son kabul edilmiş prediction revision'ı ve en son label revision'ı seçilir. Değerlendirme yalnız `availableAt <= now` ve 4h ufku dolmuşsa yapılır. Değerlendirme anahtarı `K + modelId + prediction revision + label revision`'dır; aynı girdi tekrarında yeni kayıt oluşmaz.

Rapor her model için şunları verir:

- `n`, pozitif/negatif sınıf sayıları;
- `brier`, `logLoss` (`1e-6` kırpma) ve ortalama olasılık;
- `coverage` (`due`, `evaluated`, `ratio`);
- `calibration` (10 güvenilirlik kovası, `expectedCalibrationError`, `maxCalibrationGap`);
- `drift` (ilk/ikinci yarı olasılık, sonuç oranı, Brier ve log-loss farkları).

`missingData`; eksik etiketleri, bekleyen/olgunlaşmamış etiketleri, gelecek veriyi, karantinayı ve holdout dışlamasını listeler. `minEvaluations` altı, tek sınıf, tahmin yokluğu veya eksik/bozuk kanıt `status: "ABSTAIN"` üretir.

## Ayrı kanıtlar

`evidence` altında B4.4 `baseline`, B4.5 `inference` ve `nullControl`, B4.6 `replay` sonuçları ayrı nesneler olarak geçirilir. Bunlar shadow metriğine veya birbirine karıştırılmaz; her biri sürüm, durum, hash ve kendi özet alanlarıyla `evidence` altında raporlanır.

- Eksik kanıt `evidence_missing_<tür>` üretir.
- Yanlış sürüm `evidence_version_mismatch_<tür>` üretir.
- `status !== "OK"` `evidence_unusable_<tür>` üretir.
- `canTrade`, `canChangePolicy`, `realOrder`, `strategyChange`, `modelSelection` true veya `threshold` dolu ise `evidence_safety_violation_<tür>` üretir.

Bu durumlarda rapor `ABSTAIN` olur, `canTrain=false` ve aday `ABSTAIN` olur. Kanıt içeriği değişse bile shadow tahminleri ve değerlendirmeleri değişmez.

## Yeniden eğitim adayı ve değişmeyen politikalar

Yeniden eğitim adayı yalnız şu koşullarda `PROPOSED` olur:

- rapor `OK`;
- tüm kanıtlar kullanılabilir;
- `nextPeriod` geçerli ve değerlendirilen en son `availableAt` ile karar zamanından sonra;
- aktif risk vetosu yok.

Aday `applied:false`, `automaticApply:false`, `pastPredictionsModified:false`, `policyChanged:false`, `strategyWeightChanged:false`, `thresholdChanged:false` ve `requiresRiskApproval:true` taşır. Öneri yalnız `nextPeriod` için `retrain` türündedir; eşik, strateji ağırlığı veya politika değiştirmez. Aktif risk vetosu varsa `status:"VETOED"` ve `proposal:null` olur.

`canTrain` yalnız `OK` raporda `true` olur. İşlem yetkisi her zaman `false`'tur; eğitim ve işlem yetkileri ayrıdır.

## Holdout

`holdout:true`, `isHoldout:true`, `split:"holdout"` veya protokol `holdout` aralığındaki olaylar kilitli sayılır ve karantinaya alınır. Holdout değerlendirilmez, aday hesabına girmez ve raporda yalnız dışlama sayısı olarak görünür.

## Periyodik run ve checkpoint

`runPeriodicShadowCycle(state, cycle)` girdisi boş ledger, ledger veya checkpoint olabilir. `cycle` alanları:

```json
{
  "runId": "cycle-1",
  "runAt": 1767232800000,
  "period": { "startAt": 1767196800000, "endAt": 1767232800000 },
  "nextPeriod": { "startAt": 1767232800000, "endAt": 1767283200000 },
  "events": [],
  "evidence": {},
  "protocol": { "experimentId": "exp-b4-shadow", "collectionPeriod": "period-2026-01" }
}
```

Checkpoint her çalışmada şunları taşır: `version`, `previousCheckpointHash`, `completedCycles`, `ledger` ve `checkpointHash`. `completedCycles` her `runId` için istek hash'ini, dönemleri, ledger/report hash'lerini ve durumu tutar.

- Aynı `runId` ve aynı istek tekrar gelirse checkpoint ve rapor aynı kalır (`idempotent:true`), olay veya değerlendirme çoğalmaz.
- Aynı `runId` farklı istekle gelirse `run_id_conflict` ile `ABSTAIN` döner ve checkpoint değişmez.
- Yeni `runId` yeni olayları ekler, önceki checkpoint hash'ini `previousCheckpointHash` olarak kaydeder ve yeni adayı yalnız yeni `nextPeriod` için üretir.
- Bozuk checkpoint hash'i `checkpoint_invalid` ile reddedilir.

## Sınırlamalar

- Yalnız offline sentetik veya dışa aktarılmış olaylarla çalışır; ağ, D1, cron ve yayın yoktur.
- Holdout, canlı sistem, portföy, Testnet/Futures ve gerçek emir yoktur.
- Çıktı yatırım tavsiyesi, strateji seçimi veya otomatik politika değişikliği değildir.
- `canTrade=false` ve `canChangePolicy=false` kalır.
