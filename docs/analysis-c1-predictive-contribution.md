# C1.2b göstergelerin bağımsız tahmin katkısı ve bilimsel doğrulama

`server/analysis-c1-predictive-contribution.mjs` yalnızca çevrimdışı, deterministik ve betimsel bir analiz yapar. Mevcut C1.2a matched panel çıktısını (`buildInformationPanel` raporu veya `panel.rows`) girdi olarak alır. Model terfisi, strateji/ağırlık/eşik değişikliği, canlı işlem, D1, ağ, gerçek emir ve ücretli servis yoktur. Tüm çıktılarda `canTrade=false`, `canChangePolicy=false`, `modelPromotion=false`, `modelSelection=false`, `fitsProductionModel=false`, `strategyChanged=false`, `weightsChanged=false`, `thresholdChanged=false`, `sendsRealOrders=false`, `fabricatesHistory=false`, `usesFutureData=false`, `readsHoldout=false`, `usesPaidService=false` sabittir.

## Girdi ve protokol

`runPredictiveContribution(input, protocol)` fonksiyonu şunları kabul eder:

- Üretim/araştırma modunda `input`: `buildC1InformationPanelFromB4` çıktısı ve yeniden doğrulama paketi (`evidenceChain`: ham chain/manifest/erişim/labels/gözlemler, `snapshotId`, `featureSnapshotId`, `scoreDefinitionId`, `panelHash`, `labelEvidenceHash`). Modül A00/B4/C1.2a zincirini yeniden doğrular, panel satırlarını ve hash'leri karşılaştırır; eksik/taklit/değiştirilmiş panel `verified_chain_missing`, `verified_chain_not_ok`, `verified_chain_panel_rows_mismatch` gibi nedenlerle `ABSTAIN`/`BLOCKED` olur.
- Ham `{ rows }` / `{ panel: { rows } }` satırları yalnız `synthetic: true` açık işaretiyle kabul edilir; bu çıktı `synthetic=true`, `scientificEvidence=false`, `evidenceStatus=SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE` taşır ve gerçek bilimsel kanıt sayılmaz.
- Satır kanıtı doğrulaması: `collectionPeriod` zorunlu, `featureValid=true`, `paired=true`, `validOutcome=true`, `G`/`Y`/`zero` yönü tutarlı, `decisionTime`/`endAt`/`targetTime`/`availableAt`/`scoreDefinitionId` eşleşmeli; eksik/geçersiz kanıt `ABSTAIN`, çelişki `BLOCKED` döner.
- Holdout rapor metadata'sı yalnız sayım/hash olarak taşınır; holdout satırlarının feature/G/Y değerleri okunmaz ve holdout kilidi aynen korunur.
- `protocol`: sabit `experimentId`, `collectionPeriod`, `scoreDefinitionId`, `cutoff`, önceden sabit UTC `boundaries` (`validationStartAt`, `holdoutStartAt`, isteğe bağlı `trainStartAt`, `testStartAt`, `holdoutEndAt`), `indicators`, predeclared `folds` (`{id,startAt,endAt}`), `alpha`, `effectThreshold` (`brier`, `logLoss`), `kappa`, `l2`, minimum örnek/scan/sınıf/fold/zaman bloğu, `blockHours`, `blockLength`, `bootstrapIterations`, `seed` ve `minValidReplicas`.

Fold'lar kronolojik, çakışmasız ve yalnız validation penceresinde (`validationStartAt` ile `testStartAt`/`holdoutStartAt` arasında) olmalıdır. `protocolHash` sabit protokol alanlarından üretilir. `scoreDefinitionId` satırlarla ve protokolle eşleşmezse `BLOCKED`, eksikse `ABSTAIN` olur.

## Aynı pooled K ve sabit kohort

- Aynı `K=(experimentId,scanTime,symbol)` için birebir aynı satır duplicate sayılır; farklı içerik `conflicting_k` ile `BLOCKED` olur.
- Strateji kayıtları pooled panele karıştırılmaz.
- Tüm kontroller ve gösterge modelleri aynı sabit eğitim kohortu ve aynı değerlendirme kohortu üzerinde eşleştirilir.
- `decisionTime`, `endAt`, gerçek `availableAt`, `cutoff`, hedef 4h kapanışı ve `scoreDefinitionId` doğrulanır. Gelecek (`cutoff` sonrası) kanıt `ABSTAIN`, hedef/erişim çelişkisi `BLOCKED` olur. Eksik gösterge değeri `missing_feature_evidence` ile `ABSTAIN` döner.

## Train-only sağlam normalizasyon

Her fold'da her gösterge için yalnız train satırlarından:

```text
medyan = median(train)
IQR = q75(train) - q25(train)
ölçek = IQR                                      (IQR > 0 ise, median_iqr)
ölçek = SD(train)                                (IQR = 0 ve SD > 0 ise, median_sd_fallback)
z = (x - medyan) / ölçek
```

IQR ve SD sıfırsa gösterge sabit kabul edilir ve sonuç `ABSTAIN` olur. Eval/test verisi medyan, ölçek veya model katsayılarını etkilemez.

## Kontroller ve gösterge ekleme/çıkarma

- **M0**: Jeffreys pooled baseline `p0 = (w+0.5)/(n+1)` (train).
- **M0-R**: rejim grupları için shrinkage `p_g = (w_g + kappa*p0)/(n_g + kappa)`.
- **M1**: sabit skor kovaları `[0,70)`, `[70,80)`, `[80,90)`, `[90,100]`; aynı shrinkage. Skor `0..100` dışında veya eksikse `ABSTAIN`.
- **Ekleme (`add:<kontrol>:<gösterge>`)**: `logit(p_kontrol) + beta*z_gösterge`; `beta` yalnız train fold'da deterministik 1D Newton/ridge ile fit edilir.
- **Çıkarma (`remove:<kontrol>:<gösterge>`)**: tüm göstergeli model (`kontrol+ALL`) ile o göstergeyi içermeyen model (`kontrol+ALL-<gösterge>`) train fold'da yeniden fit edilerek karşılaştırılır.

Böylece her gösterge için kontrolün ötesinde ekleme ve kontrol+diğer göstergeler içinde çıkarma katkısı ölçülür. Katsayılar ve normalizasyon değerleri fold raporunda açıkça yazılır; hiçbir model üretime alınmaz.

## Chronological purged walk-forward

Her fold için:

- Eval satırları: `split="validation"` ve `scanTime` fold penceresinde.
- Train satırları: `split="train"`, aynı scan grubunu paylaşmayan (`scanTime` eval'de yok), ve gerçek zaman kanıtıyla purge edilmiş satırlar:

```text
decisionTime < fold.startAt - (24s + 5dk)
endAt < fold.startAt
availableAt < fold.startAt
availableAt <= cutoff, decisionTime <= cutoff
```

Aynı scan grubu asla train/eval arasında bölünmez. Gerçek `availableAt` purge'a girer; geç gelen etiket eski fold train'ine alınmaz. Test bölümü eğitim/eval için kullanılmaz; yalnız sayım/hash raporlanır. Holdout kilitlidir: `locked=true`, `exposeRecords=false`, `exposeLabels=false`, `exposeFeatureValues=false`, yalnız sayım ve SHA-256 hash.

## Metrikler, bootstrap ve Holm

- Brier: `(p - Y)^2`; log-loss: `epsilon=1e-6` kırpma ile `-[Y*ln(p) + (1-Y)*ln(1-p)]`.
- Fark her zaman `model - baseline`; negatif değer iyileşme yönüdür, kötüleşme başarı sayılmaz.
- **Scan-balanced paired fark**: her scan'de model ve baseline ortalama kaybı hesaplanır, scan içi fark alınır, scan'ler eşit ağırlıkla ortalanır (`scanEqual`, birincil). `record` ağırlıklandırması duyarlılık olarak ayrıca raporlanır.
- Sabit UTC blokları: `blockHours >= 25`; blok indeksi `floor(decisionTime / (blockHours*3600000))`. Boş bloklar da zaman çizelgesinde tutulur; bloklar arası boşluklar gizlenmez.
- **Moving-block bootstrap**: `blockLength` ardışık UTC bloğu pencerelerinden seed'li yeniden örnekleme; geçerli replica sayısı `minValidReplicas` altındaysa `ABSTAIN`.
- **Centered null one-sided p-value**: bootstrap fark dağılımı gözlenen fark etrafında merkezlenir; iyileşme yönü için alt kuyruk p-değeri hesaplanır.
- **Holm** ve Bonferroni düzeltmesi tüm `comparison x metrik (brier/logLoss) x ağırlıklandırma (scanEqual/record)` ailesine uygulanır. `significant` yalnız etki eşiği + Holm + Bonferroni şartıyla true olur; bu bir model terfisi veya strateji kararı değildir.
- Yetersiz fold/scan/örnek, tek sınıf (train veya eval), sıfır varyans, yetersiz zaman bloğu/replica, çelişkili/gelecek/eksik kanıt `ABSTAIN`/`BLOCKED` üretir.

## Betimsel Spearman ve Qlib/FreqAI uyumu

- Her gösterge için eval kohortunda scan-equal ağırlıklı betimsel Spearman `Y` ve `G` ile ayrı raporlanır. Bu korelasyon nedensellik veya yatırım tavsiyesi değildir.
- Qlib/Alpha158 benzeri train-only robust medyan/IQR (gerekirse SD) normalizasyonu, chronological purged walk-forward ve sabit zaman blokları; FreqAI benzeri feature importance yerine tek-gösterge ekleme/çıkarma ve paired kayıp farkı yaklaşımı burada bağımsız offline uygulanır. Dış proje, kütüphane veya ücretli API kurulmaz/çağrılmaz.
- Deterministik sentetik pozitif kontrol (gürültüden bağımsız güçlü gösterge negatif kayıp farkı üretir) ve negatif kontrol (gürültü göstergesi anlamlı katkı ilan edilmez) testleri `tests/analysis-c1-predictive-contribution.test.cjs` içindedir.

## Çıktı ve sınırlamalar

Çıktı: `version`, `schemaVersion`, güvenlik bayrakları, `status` (`OK`/`ABSTAIN`/`BLOCKED`), `issues`/`reasons`, `protocolHash`, `config`, `counts`, `holdout`, `test`, `folds` (normalizasyon ve katsayılar dahil), `observed` (scanEqual/record fark ve ortalamaları), `descriptiveSpearman`, `bootstrap`, `results` (test ailesi), `resultsHash`, `canonicalHash` ve Türkçe `limitations`.

- Scan sayısı bağımsız örnek kanıtı değildir; bootstrap sabit UTC bloklarını yeniden örnekler ve bağımsızlık iddia etmez.
- Bu çıktı bilimsel betimsel kanıttır; model seçmez, terfi ettirmez, strateji/politika/eşik/ağırlık değiştirmez ve gerçek emir üretmez.
- Holdout ve test verisi sızmaz; holdout yalnız sayım/hash metadata içerir.
