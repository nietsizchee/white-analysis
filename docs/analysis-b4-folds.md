# B4.4a purge edilmiş fold planı

`server/analysis-b4-folds.mjs`, saf ve offline `makePurgedFolds(input, options)` fonksiyonunu yayımlar. Ağ, D1, Worker, portföy, gerçek emir veya model eğitimi içermez. `canTrade`, `canChangePolicy` ve `modelFitted` her durumda `false`dır.

## Veri sözleşmesi

Yalnız B4.2 pooled kayıtları kullanılır:

- tekil `K = (experimentId, scanTime, symbol)`; strateji kayıtları birleştirilmez;
- `horizonHours = 4`;
- geçerli gross `Y` ve `G` (yön çatışması reddedilir);
- `modelFitEligible = true`;
- `scoreDefinitionId`, `asOf`, `snapshotId` ve `featureEventAt`/`featureAvailableAt` zorunlu; `scoreDefinitionVerified`, `asOfVerified`, `snapshotVerified` ve `featureVerified` açıkça `true` olmalıdır; beklenen spec değerleri eksik kayıt alanlarının yerine geçmez;
- `decisionTime`, `endAt`, `availableAt`, `featureEventAt`, `featureAvailableAt` zorunlu UTC milisaniyedir; `featureEventAt <= featureAvailableAt <= decisionTime` ve `asOf <= decisionTime` olmalıdır; sınır eşitliğinde `sequenceVerified` gerekir;
- split, `scanTime` değil `decisionTime` üzerinden hesaplanır;
- eksik, future, duplicate ve conflict kayıtlar reddedilir; çatışmalı duplicate planı `BLOCKED` yapar;
- farklı scope kayıtları ayrı planlarda tutulur ve aynı folda karışmaz;
- aynı scan grubu tek bloktur. 30 sembol tek scan 30 bağımsız blok sayılmaz; `independentBlocks = null` ve `independenceClaimed = false`dır.

## Önceden sabit UTC sınırları

Train, validation, test ve holdout sınırları veri dağılımından otomatik seçilmez. `boundaries` veya üst düzey alanlarla açık UTC zamanları verilmelidir:

```json
{
  "validationStartAt": 1767312000000,
  "testStartAt": 1767405600000,
  "holdoutStartAt": 1767499200000,
  "holdoutEndAt": 1767585600000
}
```

`trainStartAt` isteğe bağlıdır. Sıra `validationStartAt < testStartAt < holdoutStartAt` olmalıdır. Sınırlar eksik veya geçersizse sonuç `ABSTAIN` olur ve hiçbir fold üretilmez. Bu pencereler dışında kalan kayıtlar `out_of_predeclared_range` ile reddedilir.

## Purge ve embargo

Purge kuralı her daha sonraki bölüm başlangıcı `v` için katıdır:

```text
decisionTime < v - 24h - 5m
endAt < v
availableAt < v
```

`24h + 5m` sabit minimum embargodur. Daha uzun `endAt` değerleri otomatik olarak reddedilmez; gerçek `endAt` ve `availableAt` değerleri purge kontrolüne girer. Geç etiket veya eksik zaman verisi sessizce kullanılmaz; split boş kalırsa sonuç `ABSTAIN` olur.

## Kilitli holdout

Holdout train/validation/test içine girmez. Varsayılan çıktıda holdout yalnız metadata, sayım ve hash olarak bulunur:

- `holdout.locked = true`, `holdout.redacted = true`;
- `startAt`, `endAt`, `blockCount`, `recordCount`, `symbolCount`, `blockIds`, `blocks` ve `hash`;
- `holdout.records` ve `holdoutRecords` yoktur; hiçbir holdout kaydı, `Y`/`G` değeri veya ara metrik dışa çıkmaz.

Holdout içeriği rejected/ignored listelerine de yazılmaz.

## Determinizm ve sınırlamalar

Aynı veri, sınırlar ve provenance aynı `planHash`, `foldsHash` ve fold sıralamasını üretir; girdi dizisi sırası sonucu değiştirmez. Girdi nesneleri değiştirilmez. Yetersiz veri `ABSTAIN`, provenance/duplicate çatışması `BLOCKED` döner. Bu modül yalnız betimsel fold planı üretir; model eğitmez, emir veya canlı işlem yetkisi vermez.

# B4.4b donmuş baseline

`server/analysis-b4-baseline.mjs`, saf ve offline `fitBaseline(train, spec)` ve `scoreFrozen(model, test)` fonksiyonlarını yayımlar. Yalnız sentetik/offline değerlendirme içindir. Model seçimi, eşik veya strateji değişikliği ve gerçek emir yoktur; `canTrade` ve `canChangePolicy` her durumda `false`dır.

## Train kesiti ve provenance

Train ve test kayıtları B4.4a doğrulanmış 4h pooled gross `Y` ve `modelFitEligible` kayıtlarıdır. Aynı `experimentId`, `collectionPeriod`, motor kolu (`engine`/`motor`), `scoreDefinitionId` ve snapshot-bound `asOf` zorunludur. Snapshot kimliği (`snapshotId` veya feature/label snapshot alanları) eşleşmelidir. `scoreDefinitionVerified`, `asOfVerified`, `snapshotVerified` ve `featureVerified` açıkça `true` olmalıdır. `featureEventAt` ve `featureAvailableAt` zorunlu UTC milisaniyedir; `featureEventAt <= featureAvailableAt <= decisionTime` ve `asOf <= decisionTime` ihlalleri reddedilir. Eksik, doğrulanmamış veya çatışmalı provenance `ABSTAIN` döner. Train için verilen `cutoff` sonrası future kayıtlar da `ABSTAIN` yapar.

## Modeller

Boş veri, tek sınıf (`w = 0` veya `w = n`), tek scan grubu, yetersiz rejim veya skor kanıtı ve geçersiz `kappa` durumunda sonuç `ABSTAIN` olur.

- **M0**: Jeffreys pooled baseline.

```text
p0 = (w + 0.5) / (n + 1)
```

- **M0-R**: rejim grupları için sabit shrinkage.

```text
p_g = (w_g + kappa * p0) / (n_g + kappa)
```

- **M1**: sabit B3 skor kovaları `[0,70)`, `[70,80)`, `[80,90)`, `[90,100]`; aynı shrinkage formülü kullanılır. `100` son kovaya dahildir. Boş grup `p0` ve `no_support` döner. `score / 100` olasılık değildir; skor yalnız kova anahtarıdır.

Rejim kuralları B4.3 sözleşmesiyle aynıdır: BTC15m ve ETH15m ikisi pozitif ve breadth `>52` ise `positive`; ikisi negatif ve breadth `<48` ise `negative`; diğer tam kayıt `mixed`; eksik/geçersiz kayıt `unknown`dır. `breadth` 0–1 oranı yüzdeye çevrilir. `kappa > 0` önceden sabit verilmelidir.

## Donmuş model ve skorlama

`fitBaseline` deterministik `modelHash`, `modelVersion`, `frozen = true` ve derin dondurulmuş model döndürür. Model hash'i yalnız train kesiti ve provenance'dan türetilir; test verisi fit veya ön işlemeye girmez. Test/label değişimi model hash'ini ve aynı kararların olasılıklarını değiştirmez.

`fitBaseline` train zaman kanıtını (`trainEvidence`: anahtarlar, kayıtlar, zaman blokları ve en geç karar/bitiş/erişim zamanları) model hash'ine dahil eder. `scoreFrozen(model, test)` modelin donmuş ve hash'i tutarlı olduğunu doğrular; test kayıtlarının provenance'ı modelle eşleşmelidir. Train/test `K` çakışması, train karar/bitiş/erişilebilirlik zamanının test başlangıcına sarkması veya `24h + 5m` embargo ihlali test skorlamasını `ABSTAIN` yapar. M0, M0-R ve M1 aynı test kararları için eşleştirilmiş tahmin üretir. Test verisiyle yeniden fit, eşik seçimi veya ön işleme yapılmaz.

## Metrikler

- Brier: `mean((p - Y)^2)`
- Log-loss: `epsilon = 1e-6` ile `p` kırpılır; kırpılan tahmin sayısı `clippedCount` olarak raporlanır.
- Sabit reliability binleri: `[0,0.2)`, `[0.2,0.4)`, `[0.4,0.6)`, `[0.6,0.8)`, `[0.8,1]`. Boş binlerde `meanP`, `observedRate` ve `brier` `null`dır.

Örnek: `Y = (1, 0)`, `p = (0.8, 0.2)` için Brier `0.04`, log-loss `-ln(0.8)`dır.
