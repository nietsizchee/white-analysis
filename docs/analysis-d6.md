# AKELMA D6 — bağımsız bilimsel doğrulama

D6, mevcut B4/C7/D4/D5 hesaplarını değiştirmeden, sabit bir ön kayıt ve kanıt
kapısı çevresinde yeniden çalıştırır. Bu aşama yalnız çevrimdışı sanal
araştırmadır. `canTrade=false`, `canPromote=false`, `winner=null`,
`ranking=null`; doğrulanmış gerçek ileri kanıt bulunmadıkça gerçek C7 sonucu
`UNKNOWN/ABSTAIN` kalır. Sentetik olumlu sonuçlar yalnız mekanik fixture
sonucudur; piyasa performansı veya terfi kanıtı değildir.

## Sabit doğrulama sözleşmesi

`server/analysis-d6-validation.mjs` dışa aktarımları:

- `D6_PREREGISTRATION` ve `D6_PREREGISTRATION_HASH`: B4 audit/folds/inference,
  C7.1/.2/.3 protokolü, icra sözleşmesi, 25 saatlik bloklar, 4/8 blok
  duyarlılığı, 100.000 tekrar, aile boyutları ve risk eşikleri.
- `createD6Manifest(boundaries, registeredAtMs)`: altı dönemi (keşif/eğitim,
  doğrulama, bağımsız test, kilitli holdout) ve protokol hash'lerini sabit
  manifest'e bağlar. Manifest hash'i yalnız bütünlük sağlar; tek başına
  önceden kayıt veya kaynak kanıtı değildir.
- `evaluateD6Validation(input)`: yasak dönemleri ve holdout bayraklarını
  C7 çağrılarından önce reddeder; doğrulama olaylarında `decisionTime`,
  `endAt`, quote `availableAt` ve etiket `labelAvailableAt` alanlarını ayrı
  denetler. Bir K/scan farklı 25h bloğa bölünemez. Aralık dışı olayda C7.1,
  C7.2 ve C7.3 çağrı sayıları sıfırdır.

Aralıklar UTC epoch-milisaniye tamsayılarıdır. Keşif → doğrulama → bağımsız
test → holdout sıralı olmalı; komşu pencereler arasında en az 24 saat 5 dakika
purge/embargo bulunmalı. C7 çağrılarına yalnız doğrulama penceresi verilir.
Bağımsız test ve holdout verisi açılmaz. Quote `availableAt` karar anından
sonra olamaz; etiket `labelAvailableAt`, gerçek `endAt` sonrasında ve sabit
cutoff'tan önce olmalıdır. Eksik/çelişkili zaman `ABSTAIN` olur.

Gerçek yol, D2'nin süreç-içi doğrulanmış kaynak proof'unu, eşleşen ham D1
baytlarını ve B4 `auditSnapshot` yeniden hesabını ister. JSON dosyasına
`verified`, hash veya imza benzeri alan eklemek proof üretmez. Özellikle D2
proof'u JSON'a serileştirilip tekrar okunduğunda süreç-içi doğrulama kimliği
taşınmaz; bu CLI yolu gerçek bilimsel başarı veremez ve fail-closed kalır.
Archive ya da sentetik veri, prospective ileri kanıt yerine kullanılamaz.

## İstatistik ve risk

`analysis-d6-statistics.mjs` C7 için 12 aday × 2 (L/2L) = 24 test ailesini,
C6 için ayrı 2×2×2 = 8 aileyi tanımlar. Moving-block bootstrap tohumludur,
tarama occurrence'larını ve tekrar ağırlıklarını korur, tekrarları
tekilleştirmez. Tam analiz her testte tam 100.000 tekrar ve en az 99.000 geçerli
tekrar ister; bu sayılar çalışma girdisinden küçültülemez. Dört blok ve L=4
yalnız hızlı referans testidir ve p-değeri `null`/`ABSTAIN` üretir. En az 30
bağımsız 25h blok, pozitif varyans ve önceden belirlenmiş %80 güç hesabı
gerekir. Holm ve Bonferroni düzeltmeleri C6/C7 aileleri ayrı uygulanır.

Net karşılaştırma ortak bloklarda aday eksi şampiyon maliyet sonrası özsermaye
getirisidir. Mark ile tamamen doğrulanmış derinlikten hesaplanan net
satılabilir değer, gerçekleşmiş maliyet ve açık pozisyon mark'ı birbirinin
yerine geçmez; eksik uç mark/derinlikte blok atlanmaz veya birleştirilmez.
10 kısmi satış ancak lot tamamen kapandığında tek pozisyon döngüsü sayılır.
Maliyet sonrası artışın %95 alt sınırı `max(2 bp, ölçülen maliyet hatası)`
üzerinde, PF > 1,2, MDD ≤ %10 ve şampiyona göre artışı ≤1 yüzde puan,
ES95 bozulması ≤0,10 yüzde puan olmalıdır. Gerekli metriklerden biri yoksa
risk kapısı `UNKNOWN` olur. İki kat maliyet ve rejim çıkarma sonuçları ham
kanıttan yeniden hesaplanmadıkça `ABSTAIN` kalır.

Brier, log loss, kalibrasyon binleri ve rejim raporu yalnız doğrulanmış aynı
gözlemlerden türetilebilir. Null/trend ve pozitif kontroller B4'ün sentetik
kontrol araçlarıdır; aile hatası ve güç mekanizmasını sınar, gerçek
performans kanıtı değildir. C6 temel veri ailesi, kaynak-bağlı ham temel veri
ve bağımsız ileri kanıt yoksa sekiz testin tamamını ayrı ayrı `ABSTAIN` tutar.

## Yerel kullanım

Salt okunur komut:

```sh
node scripts/analysis-d6-evaluate.mjs --dry-run --input ./d6-package.json
```

Komut ağ kullanmaz, dosya yazmaz, emir/portföy/D1 veritabanı değiştirmez.
Süreç-içi D2 proof'u JSON'dan geri yüklenemediği için dosya girdisi tek başına
gerçek doğrulamayı geçiremez. Fixture modu da yalnız mekanik sonuç üretir.
