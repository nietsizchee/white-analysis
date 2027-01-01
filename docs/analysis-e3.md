# AKELMA E3 — yerel mobil sağlık, çevrimiçi SQLite yedeği ve güvenli geri yükleme

E3, B5/D3 gölge çalışma kayıtlarını değiştirmeden okuyan yerel, salt okunur bir
sağlık ve kurtarma prototipidir. Ağ, D1, portal, ana Worker, zamanlayıcı, cron,
bildirim, gerçek emir, Testnet, Spot/Futures portföyü veya Dark Analysis
bağlamaz. `canTrade=false`, `canPromote=false`, gerçek C7 durumu
`UNKNOWN/ABSTAIN` olarak kalır. Ek bütçe sıfırdır; sanal araştırma sermayesi
1000 USDT, ücretler dahil en çok 50 USDT/emir, en çok 20 açık pozisyon ve en az
1.000.000 USDT 24 saatlik hacim sınırları gevşetilmez. Öneriler yalnız insan
incelemesine açıktır (`automaticDecision=false`, `liveStop=false`).

## Sağlık raporu (`health.v1`)

`buildE3HealthReport()` yerel raporu üretir. Girdi olarak salt okunur bir D3
SQLite yolu veya mevcut B5 `store`/durum raporu kullanılabilir. Mevcut
`buildShadowLoopStatusReport` yeniden kullanılır; durum özeti değiştirilmez ve
çoğaltılmaz. Rapor şu alanları ayrı ayrı taşır:

- motor kimliği ve sürümü (`engine.id`, `engine.version`);
- heartbeat, son başarılı tarama zamanı ve yaşı;
- son doğrulanmış kotasyon, veri yaşı ve tazelik durumu;
- gecikmiş takipler, eksik kanıt ve eksik defter sayıları;
- CAS ve fence çakışmaları ile eski fence engeli;
- kota kullanımı (yalnızca doğrulanmış girdiden);
- en son yedek durumu, yaşı ve RPO uyumu;
- durma nedeni (`stop.reason`) ve kapalı zamanlayıcı bilgisi;
- 7 günlük pencere önerisi ve yedekleme hedefleri.

Eksik veri `UNKNOWN` olur ve değer uydurulmaz. Doğrulanmamış veya eski
kotasyon `STALE`/`UNKNOWN` olarak işaretlenir; eski fiyat güncel gösterilmez ve
HTML'de değeri gizlenir. Yanlış hesap/kapsam, hash uyuşmazlığı, yinelenen
skor/değerlendirme veya eski fence `BLOCKED` sonucunu doğurur. Rapor hiçbir
gizli bilgi, kimlik bilgisi, tam sembol defteri veya ham özel kayıt içermez.

## Zamanlama ve öneri eşikleri

Saatlik ana tarama (3.600.000 ms) ileri tahmin penceresinden (300.000 ms = 5
dakika, 4 saatlik ufuk) ayrıdır. Okuyucu kontrolü 60 saniyede bir, teyit bütçesi
300 saniyedir. Bu değerler raporun `schedule` alanında ve HTML sayfasında ayrı
satırlarda gösterilir.

7 günlük pencerede zamanında yakalama oranı `%95` altına düşerse, geçerli etiket
oranı `%95` altında kalırsa veya doğrulanmış kota kullanımı `%70` ve üzerine
çıkarsa yeni araştırmayı durdurma önerisi üretilir. Öneri yalnız tavsiyedir;
hiçbir otomatik karar, canlı durdurma veya politika değişikliği yapmaz. Eksik
metrik durumunda öneri `UNKNOWN` kalır.

## Çevrimiçi yedek ve doğrulama

`createE3Backup()` iki yerel SQLite kaynağını (`checkpoint` ve `forward`) Node
`node:sqlite` çevrimiçi yedekleme API'siyle salt okunur bağlantı üzerinden ayrı
hedef dizine kopyalar. WAL'da bekleyen commit'ler anlık görüntüye dahil edilir;
hedef dosyalar tek başına açılabilir. Hedefte zaten dosya varsa veya hedef
kaynakla çakışıyorsa işlem yapılmaz, kaynak veritabanı hiçbir zaman üzerine
yazılmaz.

Her yedek için `manifest.json` ve `manifest.sha256` üretilir. Manifest dosya
adları, bayt boyutları, SHA-256 özetleri, kapsam, şema, revizyon/fence özeti,
checkpoint ve ileri kayıt sayıları, tekil run/K sayıları ve özet hash'ini
taşır. `verifyE3Backup()` manifest checksum'ını, dosya checksum'larını, SQLite
bütünlüğünü, şemayı, kapsamı, kayıt/içerik hash'lerini, checkpoint bağlantısını,
K tekrarlarını ve özet uyuşmasını doğrular. Herhangi bir hata `BLOCKED` döner.

## Güvenli geri yükleme

`restoreE3Backup()` yalnız önce doğrulanmış yedeği ayrı bir hedef dizine
kopyalar. Kaynak yedek, özgün veritabanları ve önceki dosyalar üzerine yazılmaz.
Kopya sonrası checksum ve özet yeniden doğrulanır; doğrulama başarısız olursa
oluşturulan hedef dosyalar temizlenir ve işlem `BLOCKED` döner
(`restored=false`, `fallbackUsed=false`). Daha eski veya bozuk kopyaya otomatik
geri dönüş yoktur; geri yükleme sonrası etkinleştirme elle yapılır ve eski
worker fence'i yazamaz. İki ayrı yeniden başlatma aynı doğrulanmış özet ve
checksum sonucunu verir.

RPO hedefi 24 saat, RTO hedefi 4 saattir. İkisi ayrı ayrı gerçek ölçüm
(`measured`) ve sentetik (`synthetic`) olarak etiketlenir; ölçüm yoksa durum
`UNKNOWN` kalır, uydurma süre üretilmez.

## Komut satırı

`node scripts/analysis-e3-restore.mjs` varsayılan olarak salt okunur/dry-run
çalışır ve hiçbir dosya yazmaz. Yazma işlemleri yalnız açık `--execute` bayrağı
ve ayrı hedef diziniyle yapılır. Ağ, bildirim, cron, emir, terfi veya sinyal
bayrakları reddedilir.

```text
node scripts/analysis-e3-restore.mjs
node scripts/analysis-e3-restore.mjs --health --checkpoint <d3.sqlite> \
  --scope-experiment <id> --scope-period <dönem>
node scripts/analysis-e3-restore.mjs --backup --checkpoint <d3.sqlite> \
  --forward <forward.sqlite> --target <yeni-yedek-dizini> \
  --scope-experiment <id> --scope-period <dönem> [--execute]
node scripts/analysis-e3-restore.mjs --verify --manifest <manifest.json> \
  [--scope-experiment <id> --scope-period <dönem>]
node scripts/analysis-e3-restore.mjs --restore --manifest <manifest.json> \
  --target <yeni-geri-yukleme-dizini> \
  [--source-checkpoint <asil.sqlite> --source-forward <asil-ileri.sqlite>] \
  [--execute]
```

## Yerel mobil sağlık sayfası

`docs/analysis-e3-health.html` çevrimdışı, Türkçe, erişilebilir ve yalnız yerel
bir sayfadır. 360, 768 ve 1280 piksel genişlikte tek/iki/üç sütunlu düzen,
taşma koruması, odak görünürlüğü, başlık hiyerarşisi, atlama bağlantısı,
tablo kaydırma bölgesi ve hareket azaltma tercihi içerir. Düğme, form, sinyal,
emir, işlem veya terfi kontrolü içermez; dış kaynak, script veya ağ isteği
kullanmaz. Sağlık raporu HTML'i `renderE3HealthHtml()` ile kaçışlanmış alanlar
ve gizli/eski fiyat değerleri olmadan üretir.

## Test ve doğrulama

`tests/analysis-e3.test.cjs` şunları kapsar: 360/768/1280 piksel ölçülebilir
yerel düzen; tarayıcı kapalıyken simüle zaman akışı; eski kotasyon; bilinmeyen
kota; eşik geçişleri; ağ kesintisi; iki yeniden başlatma; bozuk/eksik WAL ve
yedek; yanlış kapsam/hash; yinelenen değerlendirme; başarısız geri yükleme;
özet uyuşmazlığında `BLOCKED`; eski fence'in yazamaması ve ana motor çağrı
sayısı/durum özetinin değişmemesi. Testler `npm test` ve Python testlerinden
ayrı çalıştırılır.
