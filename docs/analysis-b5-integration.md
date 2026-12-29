# B5.1 uçtan uca offline entegrasyon

`server/analysis-b5-integration.mjs`, B1/B2/B3/B4 modüllerini gerçek API sözleşmeleriyle tek bir offline akışta birleştiren küçük bir orchestration/adapter'dır. Ağ, D1 yazımı, cron, Worker, deployment, canlı site, portföy, Testnet/Futures, gerçek emir veya ücretli servis içermez. Tüm çıktılar dondurulmuştur; `canTrade=false`, `canChangePolicy=false`, `realOrder=false`, `modelSelection=false`, `strategyChange=false` ve `threshold=null` her zaman korunur.

## Dışa açılan API

- `runAnalysisB5Integration(bundle, options)`: uçtan uca pipeline raporu üretir.
- `guardProspectiveEvents(state, events, options)`: prospective tahmin/etiket olaylarını kayıt zamanı ve revision kilidi açısından denetler.
- `buildShadowLabelEventsFromLabels(labelsReport, options)`: B4.2 pooled 4h etiketlerini B4.7 label olayına çevirir; B1 core 5m hizalı olmayanları reddeder.
- `buildProspectivePredictionEvents(input)`: donmuş model eşleştirilmiş test tahminlerini çağıranın verdiği kayıt kanıtıyla prospective prediction olayına çevirir. Verified bayrakları yalnız gerçek pipeline kanıtından türetir; uydurmaz.
- `runB5ShadowCycle(state, cycle, options)`: prospective guard + B4.7 `runPeriodicShadowCycle` sarmalayıcısıdır.

CLI:

```bash
node scripts/analysis-b5-integration.mjs --input bundle.json [--protocol protocol.json]
```

CLI yalnız yerel JSON dosyası okur ve raporu stdout'a JSON yazar; çıktı ağ veya D1 erişimi yapmaz.

## Girdi paketi

`bundle` şu alanları taşır:

```json
{
  "export": {
    "pages": [],
    "rawPages": [],
    "merged": {},
    "manifest": {},
    "featureEvents": [],
    "rawBytes": {}
  },
  "evidence": {
    "access": { "records": [] },
    "trainingCutoff": null,
    "trainingEligible": null,
    "nullControl": {}
  },
  "protocol": {
    "experimentId": "exp-b5",
    "collectionPeriod": "period-b5",
    "targetRule": "core_at_or_after",
    "folds": {
      "scoreDefinitionId": "score-v1",
      "asOf": 0,
      "scoreDefinitionVerified": true,
      "asOfVerified": true,
      "engine": "core",
      "boundaries": {
        "validationStartAt": 0,
        "testStartAt": 0,
        "holdoutStartAt": 0,
        "holdoutEndAt": 0
      }
    },
    "baseline": { "kappa": 10 },
    "inference": {},
    "replay": {
      "fixedPolicy": { "id": "paper-only", "version": "1.0.0", "hash": "…", "verified": true },
      "fixedPolicyVerified": true,
      "strategies": {},
      "events": []
    },
    "shadow": {
      "runId": "cycle-1",
      "runAt": 0,
      "period": { "startAt": 0, "endAt": 0 },
      "nextPeriod": { "startAt": 0, "endAt": 0 },
      "recordings": []
    }
  }
}
```

`pages` verilirse B2 `mergeAnalysisB2ExportPages` yerel olarak çalışır; `merged` ile çelişki `merged_export_conflict` üretir. `manifest` ve `rawPages` sağlanmadan audit `OK` olamaz. Manifest canonical/raw hash'leri çağıran tarafından gerçek kanıtla mühürlenmelidir; adapter bunları uydurmaz.

## Aşamalar

1. **export**: B2 sayfa zinciri/merged doğrulaması. Eksik sayfa zinciri ABSTAIN, bozuk zincir BLOCKED.
2. **audit**: B4.1 `auditSnapshot`. BLOCKED ise sonraki aşamalar çalışmaz; eksik kanıt ABSTAIN yapar.
3. **b1 / b3**: aynı UTC cutoff ve `targetRule` ile `buildAnalysisB1Report` ve `buildAnalysisB3Report`.
4. **labels**: B4.2 `buildLabels`; access, training cutoff ve recomputed audit kanıtıyla. `featureSnapshotId` ve `labelSnapshotId` ayrı taşınır. 4h pooled kayıtlarında `endAt` B1 `core_at_or_after` 5m hedef kapanışına eşit ve `availableAt >= endAt` olmalıdır; uyumsuzluk `b1_core_target_close_mismatch` / `label_available_before_end` ABSTAIN üretir.
5. **review**: B4.3 `reviewDecisions`; protocol `evidenceVerified` yalnız audit OK, labels OK ve recomputed training evidence varsa açılır.
6. **folds**: B4.2 pooled 4h kayıtları pooled K olarak B4.4a `makePurgedFolds`'a girer. Feature zamanları yalnız audit tarafından kabul edilmiş feature event'lerinden gelir; `scoreDefinitionVerified` ve `asOfVerified` çağıranın açık kanıtıdır. Feature snapshot ID kullanılır; label snapshot ID fold kaydına karıştırılmaz.
7. **baseline**: B4.4b `fitBaseline` (train) + `scoreFrozen` (test). Yetersiz sınıf, scan grubu, rejim, skor, kappa veya kirli provenance ABSTAIN.
8. **inference**: B4.5 `runInference` frozen eşleştirilmiş tahminlerle. Test dönemleri, alpha, min örnek/blok ve tohum protokolden gelir.
9. **replay**: B4.6 `runReplay`. Yalnız `fixedPolicyVerified=true`, doğrulanmış `fixedPolicy`, dört sabit strateji, her event'te doğrulanmış quote ve doğrulanmış intent varsa çağrılır; aksi halde `replay_fixed_policy_unverified`, `replay_quote_unverified`, `replay_intent_unverified` veya `replay_future_intent` ile ABSTAIN ve `comparable=false` olur.
10. **shadow**: B4.7 `runPeriodicShadowCycle`. Kanıt olarak gerçek `baseline`, `inference`, `replay` ve `nullControl` ayrı nesneler geçirilir. Eksik kanıt `evidence_missing_<tür>` ve ABSTAIN üretir. `nullControl` ya `evidence.nullControl` ya da `protocol.nullControl` ile çağrılan gerçek `runNullControl` çıktısıdır; yoksa uydurulmaz.

## Prospective prediction kaydı

B4.7 prediction olayı prospective sayılmak için şu alanları taşır:

- `recordedAt`: güvenilir kayıt zamanı (UTC ms);
- `recordingVerified: true` ve boş olmayan `recordingId` / `recordingReference`;
- `recordedAt >= decisionTime`, `recordedAt <= runAt` ve `recordedAt < outcomeAvailableAt` (varsa);
- varsayılan olarak `recordedAt <= decisionTime + 5 dakika` (`maxRecordingDelayMs`); bu sınır aşılırsa `recording_late_not_prospective`.

`historical_backfill_not_prospective` şu durumlarda reddedilir: `backfill=true`, `recordedAt >= decisionTime + 4h`, kayıt zamanı sonuç erişiminden (`outcomeAvailableAt` / `labelAvailableAt`) önce değilse veya kayıt zamanı `decisionTime` öncesindeyse (`recording_before_decision`). Reddedilen tahmin B4.7 defterine hiç girmez; etiketi `prediction_missing` karantinasına düşer ve değerlendirme üretilmez.

`revision > 1` prediction olayı prospective yolda kabul edilmez (`prospective_revision_locked`). Böylece ilk donmuş tahmin değerlendirmede değişmez; sonradan gelen revision geçmiş başarıyı (Brier/log-loss) iyileştiremez. Prediction olayındaki `modelId`, `modelVersion`, `modelHash` donmuş modelden gelir; feature/score/policy/snapshot/scope verified bayrakları yalnız gerçek audit, feature event, manifest policy ve snapshot kanıtından türetilir; eksikse B4.7 karantinası veya ABSTAIN devreye girer.

Prospective label olayı B4.7 sözleşmesine ek olarak B1 core 5m hizası aranır: `endAt` hem `decisionTime + 4h` hem de `ceil((decisionTime + 4h) / 5m) * 5m` olmalıdır; `availableAt >= endAt` olmalıdır. Aksi halde etiket olayı iletilmez ve neden `label_end_at_mismatch_b1_core` / `label_horizon_end_mismatch` / `label_available_before_end` olarak raporlanır.

## Yetki ve kanıt kuralları

- Top-level `canTrain` yalnız pipeline `OK`, shadow raporu `OK` ve `report.canTrain=true`, baseline `OK` ve inference `OK` ise true olur. Yetersiz zaman bloğu/model kanıtı veya eksik null control/kanıt `canTrain=false` yapar.
- `canTrade` ve `canChangePolicy` her zaman false'tur; eğitim ve işlem yetkileri ayrıdır.
- Yeniden eğitim adayı yalnız B4.7 `OK` raporunda ve geçerli `nextPeriod` için `PROPOSED` olur; `applied=false`, `automaticApply=false`, `pastPredictionsModified=false`, `policyChanged=false`, `strategyWeightChanged=false`, `thresholdChanged=false` kalır. Risk vetosu yetkisi korunur.
- Holdout kilitlidir; holdout kayıtları fold/baseline/shadow değerlendirmesine girmez.
- Aynı `runId` ve aynı istek tekrarında checkpoint ve rapor değişmez (`idempotent:true`); yeni `runId` yeni checkpoint zinciri açar ve `previousCheckpointHash` korunur. `run_id_conflict` ve bozuk checkpoint ABSTAIN verir.

## 7/24 sunucuya geçiş için checkpoint/storage/cron sözleşmesi (henüz bağlanmadı)

Bu bölüm yalnız tasarım sözleşmesidir; canlı bağlantı, deployment, D1 yazımı, cron veya gerçek emir yoktur.

- **Checkpoint**: Her periyodik çalıştırma B4.7 `analysis-b4-shadow-checkpoint-v1` nesnesini üretir (`previousCheckpointHash`, `completedCycles`, `ledger`, `checkpointHash`). Sonraki çalıştırma yalnız bu checkpoint'i state olarak alır; `restoreShadowCheckpoint` hash doğrulaması başarısızsa çalıştırma durur.
- **Storage**: Checkpoint ve ledger immutable içerik olarak sürümlü bir depoya yazılmalıdır (ör. D1 tablosunda tek aktif satır + append-only history; şema migration'ı ayrı ve geri alınabilir). B5.1 yalnız dosya/JSON state kabul eder; bu görevde D1 write veya Worker route bağlanmaz. Yazma öncesi `runId` ile tekil kayıt, yazma sonrası hash doğrulaması ve hata halinde önceki checkpoint'in korunması gerekir.
- **Cron**: Görev periyodik olarak tek `runId` (UTC dönem anahtarı) ile çalışır; aynı `runId` tekrarında idempotent sonuç kullanılır, farklı istek `run_id_conflict` ile reddedilir. Çalıştırma başlamadan önce cut-off/watermark ve dönem pencereleri sabitlenir; geç gelen veri `recordedAt` ve `outcomeAvailableAt` kurallarıyla reddedilir. Cron yalnız offline `runPeriodicShadowCycle` akışını çağırır; sinyal üretmez, politika/eşik/strateji değiştirmez, emir açmaz.
- **Backfill**: Geçmişe dönük üretilen tahminler `historical_backfill_not_prospective` ile reddedildiği için cron geçmiş performansı yeniden yazamaz; ilk tahmin revision kilidi korunur.
- **Gözlemlenebilirlik**: Her çalıştırma `runId`, `runAt`, `period`, `nextPeriod`, `checkpointHash`, `ledgerHash`, `reportHash` ve `prospective` kabul/ret özetini taşır; hata halinde checkpoint ilerlemez.

## Testler ve sınırlamalar

`tests/analysis-b5-integration.test.cjs` uçtan uca B2 export → audit → B1/B3 → labels → review → folds/baseline → inference/replay → shadow checkpoint akışını, tekrarlı cycle idempotence'ını, cutoff/feature future leakage'ını, eksik/bozuk export'u, eksik kanıt ve yetersiz zaman bloğu/model kanıtını, sabit politika + doğrulanmış intent/quote koşulunu, B1 core 5m `endAt`/`availableAt` hizasını, prospective backfill reddini, revision kilidini ve CLI'yı kapsar. Mevcut 238 test korunur; Python collector testi ayrıca çalıştırılır.

Sınırlamalar:

- Yalnız offline sentetik veya dışa aktarılmış veriyle çalışır; ağ, D1, cron, deployment, canlı site, portföy, Testnet/Futures, gerçek emir ve ücretli servis yoktur.
- B2'nin mutable follow-up ve late-arrival uyarıları ile kesin cross-table snapshot bulunmaması korunur.
- Bu modül yatırım tavsiyesi, model seçimi, eşik/strateji/politika değişikliği veya otomatik eğitim yetkisi vermez.
