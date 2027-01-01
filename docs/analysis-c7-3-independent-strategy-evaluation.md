# AKELMA C7.3 — Bağımsız Bilimsel Strateji Değerlendirmesi ve Aday Güvenlik Kapısı

## Amaç ve kapsam

C7.3, C7.1/C7.2 modüllerini yeniden yazmadan çağırır; ham girdiden C7.1 ve C7.2
raporlarını yeniden üretir, protokol/kanıt/kanonik hash'leri, 13 eşit sermayeli
defteri, ortak dönem/evren/maliyet kurallarını ve defter muhasebe kimliklerini
doğrular. Champion'a karşı 12 sabit adayın maliyet sonrası net getiri farkını
ortak kronolojik UTC bloklarında eşleştirir.

Bu checkpoint yalnız çevrimdışı araştırma değerlendirmesidir. Sıralama, kazanan,
promosyon, ağırlık değişikliği, yatırım sinyali veya gerçek emir üretmez:
`ranking=null`, `winner=null`, `selectedCandidate=null`, `canPromote=false`,
`weightChange=false`, `order=null`, `canTrade=false`.

Modül: `server/analysis-c7-3-independent-strategy-evaluation.mjs`
Testler: `tests/analysis-c7-3-independent-strategy-evaluation.test.cjs`

## C7.1/C7.2 yeniden üretimi ve kanıt zinciri

C7.3, `evaluateC7_1` ve `evaluateC7_2` fonksiyonlarını ham girdiyle çağırır ve
şunları doğrular:

- C7.1/C7.2 sürüm, protokol hash'i, kaynak protokol hash'i, icra sözleşmesi hash'i
  ve kanonik hash'ler
- C7.1 ile C7.2 içindeki C7.1 kopyasının kanonik/kanıt hash ve durum tutarlılığı
- 13 defter kimliği, kaynak/version/strategy eşleşmesi, eşit 1000 USDT başlangıç
- Ortak dönem, evren, maliyet ve icra sözleşmesi
- Defter muhasebe kimliği, maliyet uzlaşması, mark kapsaması ve unknown'suz yürütme

C7.2'nin bağımsız gerçek kaynak doğrulaması yoktur. C7.3 bunu aşmaz:

- `synthetic=false` girdide C7.1 manifest'iyla `VERIFIED_OFFLINE_RAW_SOURCE`
  elde edilse bile C7.2 `ABSTAIN` verir; C7.3 de `ABSTAIN` verir.
- Gerçek piyasa performansı ve gerçek aday durumu her zaman `UNKNOWN` kalır.
- `realCandidateStatus=UNKNOWN`, `realMarketPerformanceStatus=UNKNOWN`,
  `marketPerformanceAreReal=false`, `scientificEvidence=false`,
  `independentRealSourceVerification=false`.
- Çağıranın `verified/hash/status/results/candidates/realCandidateStatus` gibi
  iddiaları yalnız `ignoredCallerClaims` altına yazılır.

## Sınırlar, purge/embargo ve holdout kilidi

Girdi, önceden donmuş sınırları taşır:
`discoveryStartAt`, `discoveryEndAt`, `validationStartAt`, `validationEndAt`,
`holdoutStartAt` (bağımsız test) ve `holdoutEndAt`.

- Sınırlar kesin artan sırada olmalıdır.
- `validationStartAt - discoveryEndAt >= 24h + 5m` ve
  `holdoutStartAt - validationEndAt >= 24h + 5m` purge/embargo aralığı zorunludur.
- Değerlendirme yalnız validation penceresindedir; bu pencere dışındaki olaylar
  `event_outside_validation_window` ile ABSTAIN yapar.
- Holdout penceresinde olay varsa `holdout_content_supplied` ile ABSTAIN olur;
  holdout okunmaz ve raporlanmaz.
- `cutoff > holdoutStartAt` ise holdout kilidi açılmış sayılır ve ABSTAIN olur.
- Sınırlar dönem dışında olamaz; `cutoff` validation sonundan önce olamaz.

## İstatistiksel yöntem (B4.5/B4.6/C3.3 uyumlu)

C7.3, B4.5'in zaman bloğu/bootstrap sabitlerini, B4.6 esit sermayeli defter
zincirini (C7.1/C7.2 üzerinden) ve C3.3 karar protokolü eşiklerini yeniden
kullanır.

### Eşleştirilmiş blok net getirisi

- Bloklar validation penceresinde 25 saatlik UTC bloklarıdır
  (`blockHours >= 25`). Aynı scan grubu bölünmez; bir scan grubu birden fazla
  bloğa düşerse `scan_group_split_across_blocks` ile ABSTAIN olur.
- Her defter için blok sonu özsermaye, doğrulanmış bid mark ile C7.2 özsermaye
  eğrisinden alınır. Blok getirisi `E_b / E_{b-1} - 1` şeklindedir.
- Aday–champion farkı her blokta `r_aday,b - r_champion,b` olarak eşleştirilir.
- İşlem satırları veya strateji satırları bağımsız örnek sayılmaz; resampling
  birimi gerçek zaman bloğudur.
- Herhangi bir blokta gözlem/özsermaye eksikse blok uydurulmaz; `missing_block`
  ile ABSTAIN olur. Boş blok `empty_block` ile ABSTAIN olur.

### Bootstrap, çoklu karşılaştırma ve eşikler

- Seed'li moving-block bootstrap, L ve 2L blok uzunlukları için ayrı çalışır
  (L=2, 2L=4 slot; 25h bloklarla en az 4 bağımsız blok gerekir).
- Her aday için 10.000 tekrar üretilir; en az 5.000 geçerli tekrar zorunludur.
  Yetersizse `insufficient_valid_replicas` ile ABSTAIN olur.
- Test tek taraflı "iyileşme daha yüksek" yönündedir; tek taraflı alt güven
  sınırı kullanılır. Centered-error null bootstrap C3.2/B4.5 ile aynıdır.
- Önceden tanımlı test ailesi: 12 aday × 2 blok uzunluğu = 24 test. Holm ve
  Bonferroni düzeltmesi bu ailenin tamamına uygulanır.
- Ekonomik ve risk eşikleri C3.3'ten alınır: en az 10 kapanmış işlem, en az 2
  bağımsız scan, en az 4 bağımsız blok, unknown olay 0, pozitif maliyet kanıtı,
  net beklenti > 0, net P&L > 0, profit factor >= 1.2, maksimum drawdown <= %25.
- Güven aralığı sınırı, Holm/Bonferroni anlamlılığı veya risk eşikleriyle
  uyuşmazsa aday kapısı ABSTAIN olur. Sıfır payda (örneğin kayıpsız profit
  factor) ABSTAIN olur.

## Sentetik fixture ve gerçek kanıt ayrımı

- `synthetic=true` pozitif/negatif/null fixture yalnız mekanik doğrulamadır.
  `syntheticFixtureLabel=FIXTURE_SYNTHETIC`, `scientificEvidence=false`,
  `marketPerformanceAreReal=false`.
- Mekanik kapıyı geçen sentetik aday `gateStatus=MECHANICAL_PASS_ONLY` alır;
  `candidateStatus` yine `UNKNOWN` kalır ve gerçek aday ilanı yapılmaz.
- Negatif/null fixture'da kapı ABSTAIN olur; anlamlılık uydurulmaz.
- Gerçek bağımsız kanıt D aşamasında sağlanıncaya kadar gerçek aday durumu
  `UNKNOWN/ABSTAIN` kalır.

## D aşaması için donmuş protokol ve gerekli kanıt

`frozenProtocol` ve `requiredEvidenceForStageD` rapor içinde verilir. Sonraki
bağımsız değerlendirme için gerekli minimum kanıt:

1. Bağımsız gerçek kaynaktan ham olay/defter/manifest doğrulaması ve C7.1/C7.2
   hash'lerinin yeniden üretimi.
2. 13 eşit sermayeli defterin ortak dönem/evren/maliyet/icra sözleşmesi ve tam
   muhasebe kimliği.
3. Tüm açık pozisyonlar için doğrulanmış bid mark, eksiksiz mark kapsaması ve
   unknown/eksik derinlik/çelişki içermeyen yürütme kanıtı.
4. Önceden donmuş discovery/validation/bağımsız test sınırları, 24h+5m
   purge/embargo ve kilitli holdout kanıtı.
5. Validation içinde her aday ve champion için yeterli kapalı işlem, bağımsız
   scan/blok ve pozitif maliyet kanıtı.
6. Seed'li moving-block bootstrap L/2L, Holm/Bonferroni ve güven aralığı
   uyumu; net risk eşiklerinin sağlanması.
7. Holdout açılmadan bağımsız D aşaması testi.

## Çıktı, hash ve güvenlik

Rapor `protocolHash`, `thresholdsHash`, `sourceC7_1ProtocolHash`,
`sourceC7_2ProtocolHash`, `executionContractHash`, `evidenceHash` ve
`canonicalHash` içerir. `verifyC7_3CanonicalHash(report)` kanonik hash'i
doğrular; hash girdi olay sırasından bağımsızdır ve tekrarlanabilirdir.

`C7_3_SAFETY` ve rapor alanları; kazanan/sıralama/promosyon/ağırlık değişikliği,
sinyal, gerçek emir, canlı ağ, D1 yazımı, Testnet, ücretli hizmet, deploy, C6
kullanımı, holdout açma, geç eşik/parametre değişikliği ve blok uydurma
olmadığını garanti eder.

## Testler

`tests/analysis-c7-3-independent-strategy-evaluation.test.cjs` şunları kapsar:

- Pozitif sentetik fixture: 12 adayın blok bazlı net getiri farkı, L/2L
  bootstrap, Holm/Bonferroni, güven aralığı ve risk eşikleriyle mekanik geçiş;
  gerçek aday durumu yine `UNKNOWN`.
- Negatif ve null fixture: anlamlı iyileşme kurulmaz, kapı ABSTAIN olur.
- Sıfır payda (kayıpsız profit factor) ve yetersiz örnekte ABSTAIN.
- Eksik blok ve yetersiz bağımsız blokta blok uydurmadan ABSTAIN.
- Eksik mark/unknown yürütme kanıtında UNKNOWN/ABSTAIN.
- Purge/embargo ihlali, holdout olayı, cutoff ile holdout açma ve scan grubu
  bölünmesinde ABSTAIN.
- Gerçek girdide C7.1/C7.2 yeniden üretimi ve C7.2'nin UNKNOWN kalması;
  çağıran iddialarının yok sayılması.
- C6, holdout/eşik override'ları ve geç eşik değişikliği reddi; donmuş protokol
  ve sabit güvenlik bayrakları.
- Deterministik tekrar, girdi sırası bağımsızlığı, kanonik hash doğrulaması ve
  donmuş C4/C5 referansı.
