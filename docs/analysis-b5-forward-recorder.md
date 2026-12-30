# B5.5b değişmez ileri tahmin kaydı

`server/analysis-b5-forward-recorder.mjs`, B5.4 trusted reader'ın geçmiş test fold'unu yeniden puanlamasından ayrı, saf çevrimdışı bir ileri (prospective) tahmin kaydedicisidir. Ağ, D1 yazımı, cron, Worker, deployment, canlı site, portföy, Testnet/Futures, gerçek emir, ücretli servis, model terfisi veya strateji değişikliği yoktur. `canTrade=false` ve `canChangePolicy=false` her sonuçta korunur.

B5.4 reader recording referansı ekleyen olasılıkları geçmiş etiketlenmiş fold'dan üretir. Bu gerçek ileri kayıt kanıtı değildir. B5.5b yalnız taze, sonucu bilinmeyen adayı donmuş B4 modeliyle kaydeder; etiketi sonradan yalnız kayıtlı tahmine uygular.

## Dışa açılan API

- `verifyFrozenBaselineModel(model)` → hash doğrulamalı donmuş model, train provenance/embargo ve model hazır olma zamanı
- `verifyForwardCandidateEvidence(evidence, options)` → mühürlü aday/feature/acquisition/policy kanıtı doğrulaması
- `computeForwardProbabilities(modelCheck, candidate)` → M0, M0-R, M1 olasılıkları
- `recordForwardPrediction(options)` → atomik immutable tahmin kaydı ve 5 dakikalık kesinleşme confirmation'ı
- `verifyForwardConfirmation(confirmation, prediction)` → payloadHash'e bağlı confirmation doğrulaması
- `evaluateForwardLabel(options)` → yalnız kesinleşmiş ve kayıtlı tahmini doğrulanmış 4h close ile değerlendirme
- `createForwardPredictionStore({ backend })` → atomik `create-if-absent` store sarmalayıcısı
- `createSqliteForwardStorage({ path })` → ayrı SQLite dosyası/bellek backend'i (production'a bağlanmadı)
- `createInMemoryForwardStorage()` → test çevrimdışı backend'i
- `sealForwardEvidenceBundle(bundle)` / `sealForwardLabelEvidence(bundle)` → ham içerik + SHA-256 mühürü
- `verifyForwardLabelEvidence(evidence, options)` → etiket kanıtı doğrulaması
- `ANALYSIS_B5_FORWARD_RECORDER_VERSION = "analysis-b5-forward-recorder-v1"`
- `ANALYSIS_B5_FORWARD_PREDICTION_VERSION = "analysis-b5-forward-prediction-v1"`
- `ANALYSIS_B5_FORWARD_EVALUATION_VERSION = "analysis-b5-forward-evaluation-v1"`
- `ANALYSIS_B5_FORWARD_CONFIRMATION_VERSION = "analysis-b5-forward-confirmation-v1"`
- `ANALYSIS_B5_FORWARD_STORE_VERSION = "analysis-b5-forward-store-v1"`
- `FORWARD_CAPTURE_WINDOW_MS = 300000`

## Tahmin kaydı sözleşmesi

Girdi kanıtı `{ scope, candidate, featureSnapshot, acquisition, policy }` içeriği ile birlikte `adapter`, `rawBytes`, `rawSha256` ve `canonicalSha256` taşır. Modül ham baytları ve kanonik hash'i kendisi yeniden hesaplar. Çağıranın verdiği `verified=true` bayrağı tek başına kanıt değildir; mühürsüz veya hash'i uyuşmayan kanıt eksikse `ABSTAIN`, tahrifse `BLOCKED` döner.

- **Model**: `model.status="OK"`, `model.frozen=true` ve `FROZEN_MODEL_VERSION` gerekir. `modelHash`, `hashPayload` üzerinden yeniden hesaplanır; uyuşmazlık `model_hash_mismatch` BLOCKED olur. Olasılıklar yalnız hash'e bağlı `hashPayload` parametrelerinden (`p0`, M0-R rejim grupları, M1 skor kovaları) hesaplanır. `scoreFrozen` çağrılmaz ve sahte Y/G verilmez.
- **Train provenance/embargo**: train kayıtlarının K, karar/bitiş/erişim zamanları, sayıları ve maksimumları hash'li payload'dan doğrulanır. `modelReadyAt = max(maxEndAt, maxAvailableAt)`, `embargoUntil = maxDecisionTime + BASELINE_PURGE_GAP_MS` olur. Aday kararı model hazır değilse `ABSTAIN` (`model_not_ready`), embargo içindeyse veya K çakışıyorsa `BLOCKED` (`embargo_violation`, `train_candidate_overlap`) olur.
- **Kimlik ve zaman**: `scope`, `K=(experimentId, scanTime, symbol)`, ayrı `decisionTime` zorunludur; `decisionTime >= scanTime`. `targetTime = decisionTime + 4h`, `endAt = ceil(targetTime / 5m) * 5m`.
- **Taze kanıt**: Feature snapshot yalnız `availableAt <= decisionTime` iken geçerlidir. Acquisition `requestStartedAt <= exportStartedAt <= pageAcquiredAt <= receiptAt <= recordedAt` sırasında olmalı ve `decisionTime` sonrası taze olmalıdır. `clockMonotonic=false`, `cutoffExtended=true`, eski acquisition, geç capture veya geri tarihleme reddedilir.
- **Y/G bilinmeyen aday**: Adayda veya kayıtta `Y`/`G` sonucu taşınmaz; kayıt `Y=null`, `G=null`, `outcomeKnown=false` tutar.
- **Kısa pre-fixed pencere**: Capture yalnız `[decisionTime, decisionTime + FORWARD_CAPTURE_WINDOW_MS]` aralığındadır (`FORWARD_CAPTURE_WINDOW_MS=5 dakika`). Pencere dışında `capture_window_closed` BLOCKED olur.
- **Immutable kayıt**: Kayıt `scope`, `K`, ayrı `scanTime`/`decisionTime`, `targetTime`, `endAt`, `modelHash`, `policyHash`, `featureHash`, `referencePrice`, `probabilities`, gerçek `recordedAt` ve `payloadHash` taşır. Kayıt hash'i `payloadHash` hariç kanonik payload'dan hesaplanır.
- **Atomik yazma**: Backend `read(key)`, `createIfAbsent(key, record)`, `list(prefix)`, `readConfirmation(payloadHash)`, `createConfirmationIfAbsent(payloadHash, record)` ve `listConfirmations()` sözleşmesini sağlar. Aynı K ve aynı payload/hash tekrarı `idempotent=true` döner ve yeni satır yazmaz. Aynı K farklı payload ile gelirse `conflicting_k` BLOCKED olur; ilk kayıt değişmez.
- **5 dakikalık kesinleşme kanıtı**: Yazmadan sonra kayıt geri okunur; payload ve hash tam eşleşmezse `commit_not_confirmed` BLOCKED olur ve confirmation yazılmaz. Readback eşleştikten sonra `payloadHash`'e bağlı ayrı, immutable bir `forward_confirmation` kaydı atomik `create-if-absent` ile yazılır. Bu kayıt `predictionPayloadHash`, `observedPayloadHash`, `readbackVerified`, `recordedAt`, `confirmedAt`, `commitLatencyMs`, `captureWindowMs`, `captureWindowEndAt`, `targetTime`, `endAt`, K ve scope taşır; kendi `payloadHash`'i kanonik payload'dan hesaplanır ve SQLite'ta ayrı `forward_confirmations` tablosunda saklanır.
- **Kesinleşme penceresi**: `confirmedAt >= recordedAt` ve `confirmedAt <= decisionTime + FORWARD_CAPTURE_WINDOW_MS` (5 dakika) olmalıdır; ayrıca `confirmedAt < targetTime` ve `< endAt`. Geç confirmation `confirmation_outside_capture_window` + `capture_window_closed` + `commit_not_confirmed` BLOCKED döner ve hiçbir confirmation yazılmaz.
- **Idempotent tekrar**: Aynı payload yeniden geldiğinde ilk geçerli confirmation okunur ve aynen kullanılır (`confirmationIdempotent=true`, `confirmedAt`/`commitLatencyMs` değişmez). İkinci bir confirmation satırı açılmaz; sonraki (daha geç) saat ilk kanıtı ezmez.
- **Saat gerilemesi**: Store'daki en büyük `recordedAt`/`evaluatedAt` değerinden küçük saat `clock_regressed` BLOCKED döner; confirmation yazılmaz. Confirmation `confirmedAt` değeri global monotonluk tabanına katılmaz; kendi tahmin penceresine göre denetlenir. Böylece aynı payload'ın tekrarı `clock_regressed` ile engellenmez.
- **Restart**: Kalıcı SQLite dosyası kapatılıp yeniden açıldığında aynı `payload`, `payloadHash` ve confirmation okunur. `payload_json` veya hash sütunu değiştirilirse `store_hash_mismatch` BLOCKED olur; confirmation JSON'u tahrif edilirse `readConfirmation` `store_corrupt` döner.
- **Yarım commit değerlendirilemez**: `evaluateForwardLabel` yalnız `payloadHash`'e bağlı geçerli confirmation bulunan kaydı değerlendirir. Confirmation yoksa (geç commit, yarım commit, başarısız readback, gerileyen saat, restart sonrası eksik satır) sonuç `ABSTAIN`/`prediction_not_confirmed`, tahrifli veya pencere dışı confirmation `BLOCKED` olur ve hiçbir evaluation yazılmaz.

## Etiket değerlendirme sözleşmesi

`evaluateForwardLabel` yalnız store'daki kayıtlı tahmini okur; model çağırmaz ve olasılığı yeniden hesaplamaz. Etiket kanıtı da mühürlü ham içerik ve hash taşımalıdır.

- Etiket `K`, `scanTime`, `decisionTime` ve `symbol` kayıtlı tahminle tam aynı olmalıdır; uyuşmazlık `label_k_mismatch`, `label_decision_time_mismatch` vb. BLOCKED olur.
- 4h gross etiket olmalıdır: `horizonHours=4`, `targetTime=decisionTime+4h`, `endAt=ceil(targetTime/5m)*5m`, `availableAt >= endAt`, `labelValid=true`, `grossStatus="valid"`.
- **Yeniden hesaplanan G ve Y**: Etiket, doğrulanmış 4h kapanış fiyatını (`close`) ve kapanış zamanını (`closeAt`) mühürlü içerikte taşır. `closeAt` kanonik `endAt` olmalıdır (`label_close_time_mismatch`). Gross getiri kayıtlı `referencePrice` ile `G=100*(close/referencePrice-1)` olarak yeniden hesaplanır (hesaplamada iptal hatasını önlemek için `100*(close-referencePrice)/referencePrice` biçimi kullanılır) ve `Y=(G>0)` türetilir. Bildirilen `Y`/`G` türetilen değerle uyuşmazsa `label_y_mismatch`/`label_g_mismatch` BLOCKED olur; eksik `close` `label_close_missing` ABSTAIN, geçersiz kayıtlı `referencePrice` `prediction_reference_price_invalid` BLOCKED döner.
- **Gerçek erişim ve kanonik hedef korunur**: Etiketin `availableAt` değeri olduğu gibi kullanılır; `targetTime`/`endAt` yalnız kanonik 4h hedefiyle eşleşiyorsa kabul edilir. Kayıtlı olasılıklar (`probabilities`) yeniden hesaplanmaz; değerlendirme yalnız saklanan M0/M0-R/M1 değerlerini kullanır.
- `now < availableAt` ise etiket erken sayılır (`label_not_available_yet`) ve değerlendirme yazılmaz. Kullanılabilir etiket ilk kez değerlendirilir ve tek bir immutable evaluation kaydı oluşturur.
- Eksik provenance (`featureSnapshotId`, `labelSnapshotId`, `source`, tahminle eşleşen `featureHash`) güvenli biçimde `ABSTAIN` döner. Hash tahrifi `BLOCKED` olur.
- Aynı etiketin tekrarı `idempotent=true`, `evaluated=false` döner ve ikinci kayıt açmaz. Aynı K için çelişkili etiket `conflicting_label_duplicate` BLOCKED olur.
- Değerlendirme yalnız kayıtlı `probabilities` ile doğrulanmış 4h gross `Y` ve `G` kullanır; Brier ve log-loss hesaplar. Kayıtlı tahminin `recordedAt` değeri etiket erişiminden/outcome zamanından önce değilse `prediction_not_before_outcome` BLOCKED olur.
- Evaluation kaydı ayrıca `predictionConfirmedAt`, `confirmationHash`, `commitLatencyMs`, `labelClose`, `labelCloseAt`, `labelReferencePrice`, `labelGrossFormula` ve gerçek `labelAvailableAt` taşır. `evaluationSignature` artık `confirmationHash`'i de kapsar; confirmation değişirse imza değişir.

## B5 checkpoint lease regresyonu

`analysis-b5-shadow-loop.mjs` içindeki checkpoint `commit` işlemi lease sahibini, lease `runId` eşleşmesini ve lease expiry'sini denetler. Yanlış `runId` `lease_run_mismatch`, süresi dolmuş lease `lease_expired` döner ve checkpoint/revision değişmez. Dar regresyon `tests/analysis-b5-shadow-loop.test.cjs` içinde korunur.

## Testler ve sınırlamalar

`tests/analysis-b5-forward-recorder.test.cjs` B5.5b sözleşmesini kapsar: 10:00 scan, 10:02 decision, 10:02:01 taze acquisition/capture ile gerçek SQLite dosyasına M0/M0-R/M1 kaydı; restart sonrası aynı payload/hash okuma; 14:05 canonical endAt ve 14:12 erişimli etiketin 14:10'da reddi ve 14:12'de bir kez değerlendirilmesi; aynı payload duplicate idempotence'ı; aynı K çelişkisi; payload tahrifi; geç kayıt/geç acquisition/erken kayıt; model hash uyuşmazlığı; eksik provenance ve yalnız `verified=true` bayrağı; model hazır olma/embargo; yanlış K/target/endAt; eksik provenance; çelişkili duplicate etiket ve saat gerilemesi.

`tests/analysis-b5-timefix.test.cjs` B5.5c regresyonlarını ekler: payloadHash'e bağlı atomik confirmation ve `commitLatencyMs` kanıtı; idempotent tekrarda ilk confirmation'ın korunması; restart sonrası confirmation ile değerlendirme; geç commit (`confirmation_outside_capture_window`), yarım commit, başarısız readback ve gerileyen saat sonrası kaydın değerlendirilememesi; tahrif edilen veya başka payloadHash'e bağlanan confirmation; `G=100*(close/referencePrice-1)` ve `Y=(G>0)` türetimi ile `label_y_mismatch`/`label_g_mismatch`/`label_close_missing`/`label_close_time_mismatch`; trusted reader'ın yeniden hesaplanan zincirden aday/feature/model readyAt/scope/K kanıtı alması ve caller flag'in tek başına yetmemesi. Mevcut 277 JS testi korunur; 4 Python collector testi ayrıca çalıştırılır.

Sınırlamalar:

- Yalnız offline sentetik veya dışa aktarılmış veriyle çalışır; gerçek D1, cron, deployment, canlı site, portföy, Testnet/Futures ve gerçek emir yoktur.
- SQLite backend ayrı bir dosya/bellek deposudur; üretim şemasına veya D1'e bağlanmaz.
- Modül yatırım tavsiyesi, model seçimi, eşik/strateji/politika değişikliği veya otomatik işlem yetkisi vermez.
