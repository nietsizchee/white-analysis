# AKELMA D3 — ileri gölge öğrenme

D3, B5 trusted reader ve B5 forward recorder'ın üstünde yerel, ileriye dönük
bir gölge çalışma katmanıdır. Ağ, D1 yazımı, emir, otomatik zamanlayıcı, model
seçimi veya terfi yetkisi içermez. `canTrade=false`, `canPromote=false` ve gerçek
C7 durumu `UNKNOWN` olarak kalır. D3, 1000 USDT sanal sermaye, ücret dahil en
çok 50 USDT/emir, 20 pozisyon ve en az 1 milyon USDT 24 saat hacim koşullarını
gevşetmez.

## Kalıcı kayıt ve kira

`createSqliteD3ShadowStorage({ path })` yalnızca kalıcı yerel SQLite dosyası
kabul eder; `:memory:` kabul edilmez. Kayıt veritabanı WAL ve `synchronous=FULL`
kullanır. Her kapsam için revision, kayıt hash'i ve fencing counter tutulur;
ayrı benzersiz run kimliği tablosu başka bir koşunun aynı `runId` değerini
kullanmasını reddeder. Aynı kapsam ve sahibiyle tamamlanmış bir `runId` tekrar
çağrılırsa önceki kalıcı koşu sonucu döner; süreç kimliğinin değişmesi replay'i
engellemez. B5 `createShadowCheckpointStore` bu depodaki `read` ve
`compareAndSwap` işlemlerini kullanır.

Kira sahibi `owner`, `processId`, `runId`, `fence`, `expiresAt`, `revision` ve
mevcut `checkpointHash` ile bağlanır. Süresi geçerli kira sadece aynı
owner/process/run/fence tarafından yenilenebilir. Süresi dolmuş kira devralınırken
fence artar. Kayıt revizyonu, checkpoint/koşu sonucu ve başarılı koşunun kira
bırakması tek `BEGIN IMMEDIATE` CAS işleminde yazılır; eski fence, hash uyuşmazlığı,
run kimliği tekrarı veya CAS yarışı yazmayı reddeder. Kira zamanları SQLite
saatiyle değerlendirilir. Eski B5 kayıtları checkpoint'i koruyarak okunur; eski
süresi dolmuş kira ilk devralmada fence counter ile yükseltilir. WAL dosyası da
çalışma alanında özel erişimli yerel dosya olarak tutulmalıdır.

Checkpoint hash'i değişmese de yeni tamamlanan koşu için heartbeat/koşu sonucu
ve kira bırakma kalıcı CAS ile yazılır. İleri kayıt/confirmation yazımı ile
finalizasyon arasındaki süreç kesilirse checkpoint CAS'i gerçekleşmez; sonraki
çalışma yeni `runId` ile aynı K'yi tekrar kaydeder. Recorder aynı payload için
önceki prediction ve confirmation kayıtlarını okur, `confirmedAt` değerini
korur ve K'yi ikinci kez saymaz. Süresi dolan eski fence finalizasyonda yazamaz.

## Kanıt yolu

`createAnalysisD3Runtime` kapalı/yalnız elle çağrılan bir çalışma nesnesi döndürür.
Yapılandırmada ayrı checkpoint ve B5 forward SQLite yolları, D2 kanıt bankası
ve frozen B5 modeli gerekir. Her çalıştırmada D1 ham zarfı ve imzalı receipt
D2 bankasına verilir; yalnız bankanın `WeakSet` ile tanıdığı, sentetik olmayan,
prospective kaynak ispatı kabul edilir. Archive, caller `verified` bayrağı veya
elle verilmiş hash prospective kanıt sayılmaz.

D1 kapsamı D3 kapsamıyla aynı olmalı, zarf tam/OK olmalı, B5 cevapları D1
satırlarıyla birebir eşleşmeli ve B5 trusted reader'ın ham sayfa zinciri ile
yeniden hesaplanan B4 audit'i OK olmalıdır. D1 edinim zamanı, imzalı D2 receipt
ve B5 sayfa edinim zamanları ilerleyen bir zincir oluşturmalıdır. Birleşik D1,
D2 ve B5 bağı hash'i başarılı checkpoint koşusunun `lastRun` alanına yazılır.
Eksik ya da tutarsız bir halka `UNKNOWN`/`ABSTAIN` veya bozuk kanıtta `BLOCKED`
döndürür; eksik veri sentetik bir sonuca çevrilmez.

## İleri tahmin ve etiket

Her aday için `K=(experimentId, scanTime, symbol)` kullanılır; `decisionTime`
ayrı saklanır. Aynı K için B5 zincirinde M0, M0-R ve M1'in üçü de bulunmalı,
aynı karar anına ve doğrulanmış model hash'ine bağlanmalı; özellik erişim zamanı
karar anından ileri olamaz. D3 tek bir sealed forward evidence üzerinden B5
`recordForwardPrediction` çağırır. Mevcut recorder kalıcı yazı, hash doğrulamalı
geri okuma ve en geç `decisionTime + 300000 ms` içinde teyit koşulunu uygular.
Yeniden denemede mevcut K'nin ilk `recordedAt` değeri kullanılır; böylece aynı
payload/confirmation idempotent okunur, fakat farklı içerik aynı K altında
çatışma olarak kalır.
Geç tahmin kaydı ABSTAIN/BLOCKED olur; geçmiş arşiv bugünkü prospective
tahmine dönüştürülmez.

4 saatlik etiket ancak trusted B5 dışa aktarımındaki aynı K etiketiyle birebir
eşleştiğinde, `endAt` ve doğrulanmış `availableAt` erişilebilir olduktan sonra
`evaluateForwardLabel`'a verilir. Recorder etiketi tahminden yeniden hesaplar
ve değerlendirmeyi idempotent tutar. Erken, eksik, çakışan veya revize edilmiş
etiket puanlanmış gibi gösterilmez.

## Çalıştırma ve sağlık

Zamanlayıcı varsayılan olarak kapalıdır; runtime herhangi bir cron/timer
başlatmaz. CLI varsayılan çağrıda yalnızca `scheduler_disabled` bildirir.
`node scripts/analysis-d3-shadow.mjs --dry-run --synthetic` yalnız sentetik,
ağsız yerel kipte çalışır; gerçek D1/D2/B5 kaydı başlatmaz.

Sağlık görünümü heartbeat, son başlama/bitme, gecikme, eksik etiket sayısı,
CAS/fence çakışmaları, kapanma nedeni ve kapalı zamanlayıcı durumunu içerir.
Hiçbir sağlık alanı işlem ya da terfi izni anlamına gelmez.
