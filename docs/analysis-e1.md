# AKELMA E1 — izole Spot Testnet demo sözleşmesi

E1, yalnız sentetik olayları doğrulayan ve demo hesabı durumunu saf biçimde
mutabık kılan yerel bir test sözleşmesidir. Adaptör kapalıdır:
`adapterEnabled=false`, `canTrade=false`, `canPromote=false` ve gerçek C7
`UNKNOWN/ABSTAIN` kalır. Modül ağ istemcisi, canlı rota, credential, imza
üretimi, kalıcı kayıt veya ana/hızlı paper portföyüne bağlantı içermez.
Sentetik olaylar gerçek piyasa/hesap/emir kanıtı değildir.

## Sürümlü sözleşme

`server/analysis-e1-demo-contract.mjs` içindeki `E1_DEMO_CONTRACT` sürümü
`E1-DEMO/1.0.0`'dır. Sözleşme yerel `server/worker.mjs` ve
`server/testnet-auto.mjs` çağrı örüntülerinden türetilmiştir; resmi Binance
protokol belgesi doğrulaması değildir. Gelecekteki bir adaptör için tanınan
tek origin `https://testnet.binance.vision` ve tek host
`testnet.binance.vision` olur. Başka origin/host, port, protokol veya URL
reddedilir. Bu sürümde taşıma yalnız `createLocalFakeTransport` ile
oluşturulan yerel sentetik taşıyıcıdır; gerçek adaptörün etkinleştirilmesi
kapsam dışıdır.

Kaynakta gözlenen izinli yollar ve yöntem/parametre isimleri:

| Yöntem | Yol | Kaynakta gözlenen parametreler |
|---|---|---|
| GET | `/api/v3/time` | yok |
| GET | `/api/v3/exchangeInfo` | isteğe bağlı `permissions`, `symbol` |
| GET | `/api/v3/ticker/bookTicker` | isteğe bağlı `symbol` |
| GET | `/api/v3/account` | isteğe bağlı `omitZeroBalances` |
| GET | `/api/v3/order` | gerekli `symbol`, `origClientOrderId` |
| GET | `/api/v3/myTrades` | gerekli `symbol`, isteğe bağlı `orderId` |
| POST | `/api/v3/order` | gerekli `symbol`, `side`, `type`, `newClientOrderId`; `quantity` veya `quoteOrderQty`'den tam biri; isteğe bağlı `newOrderRespType` |
| POST | `/api/v3/order/test` | POST emir parametreleriyle aynı |

Yardımcı isteklerde kaynak kod `recvWindow=5000`, Testnet sunucu saatinden
`timestamp` ve HMAC-SHA256 imzalı sorgu kullanıyor; bu E1'e anahtar, imza,
header veya credential taşıma yetkisi vermez. E1 bunları üretmez, saklamaz,
okumaz veya loglamaz. Resmi dokümana göre kesin filtre/ücret, emir
eşleştirme ve settlement davranışı, yetki matrisi ve parametrelerin güncel
borsa uyumluluğu `UNKNOWN`'dır. `-2015` yalnız anahtar/IP/izin hata ailesi
olarak durdurulur; belirli neden atanmaz.

`validateDemoRequest(spec)` her yerel çağrıyı hedef, ayrı demo hesap kimliği,
yöntem, yol, parametre isimleri ve yerel önkoşullara göre reddeder veya
doğrular. Yerel 422 alt kodları saat için `CLOCK_SKEW` /
`CLOCK_INPUT_INVALID`, 240 kapalı mum için `CLOSED_CANDLE_COUNT`, sembol
eksikliği için `SYMBOL_MISSING` ve kalan şema ihlalleri için
`SCHEMA_INVALID`'tir. Yeni alışta eksik hacim `MARKET_VOLUME_UNKNOWN`, eşik
altı hacim `MINIMUM_VOLUME_NOT_MET` olur. İmzalı kaynak-gözlemi olan yollarda
yerel/sunucu saati zorunludur; mutlak fark 5000 ms üstündeyse `CLOCK_SKEW`
üretilir. Emir testinde 240 kapalı mum zorunludur. Yerel risk sınırları sanal
araştırma sermayesi 1000 USDT, ücret dahil emir başına en
çok 50 USDT, en çok 20 açık pozisyon ve yeni sanal alışta 24 saatlik hacim
en az 1 milyon USDT'dir. Hacim önkoşulu sentetik bağlamda `volume24hUsd`
olarak sağlanır; eksik veya eşik altı alış reddedilir. Hacim ve emir miktarı
ancak bu sentetik modelde denetlenebilir; gerçek sembol filtreleri/ücretler
`UNKNOWN`'dır.

## Hata ve mutabakat

`classifyDemoError(event)` HTTP durumu (`httpStatus`), borsa kodu
(`exchangeCode`) ve hata katmanını (`local`, `transport`, `exchange`) ayrı
tutar; ham mesaj/yanıtı yansıtmaz. `-1021` saat penceresi, `-1022` imza
reddi, `-2015` durdurma ve `-1104` parametre sayısı uyumsuzluğu ayrı
sınıflanır. `-1104` yalnız güvenli parametre adlarını (`unexpected` ve
`duplicate`) raporlar, parametre değerlerini asla raporlamaz. HTTP 429
oran sınırlaması, 418 IP engeli olarak ayrıdır. Otomatik tekrar politikası
yoktur.

`reconcileDemo(state, event)` dış girdileri kopyalayıp yalnız tanımlı sanal
alanları günceller. Ön kabul (`PRE_ACCEPTANCE`), kabul
(`ORDER_ACCEPTED`), fill/kısmi fill (`FILL`/`PARTIAL_FILL`), iptal
(`ORDER_CANCELLED`) ve reset (`RESET`) ayrı olaylardır. Fill ID tekilliği
aynı gerçekleşmenin ikinci kez bakiyeye eklenmesini engeller. Zaman aşımı
ve belirsiz POST sonucu `OUTCOME_UNKNOWN` olur; aynı `clientOrderId` ile
önce `ORDER_STATUS` uzlaştırması istenir. Bulunamayan emir tekrar
gönderilmez; otomatik tekrar yoktur. Reset yeni `e1-demo-NNNN` hesap kimliği
oluşturur, önceki durum nesnesini değiştirmez ve paper defterlerini
alamaz/güncelleyemez.

Test fixture'ı `tests/fixtures/analysis-e1-demo.json` sentetiktir, dış ağ
kullanmaz ve credential içermez. Testler `npm test` üzerinden çalışır.
Python testleri bu modülün parçası değildir; mevcut tüm test komutları
değiştirilmeden ayrıca çalıştırılır.
