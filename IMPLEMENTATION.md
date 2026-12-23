# White Analysis · Spot bağlantısı ve sanal işlem

GitHub Pages yalnızca web klasörünü sunar. Sunucuda kayıtlı hesaplar, Testnet bağlantıları ve zamanlanmış görevler özel paneldedir. Bu depoya hesap verileri, anahtarlar, özel dağıtım ayarları ve oturumlu çalıştırıcılar dahil edilmez.

## Doğrulama

Node.js 24 ile çalıştırın.

```sh
node --test tests/*.test.cjs
npm run build
node --check dist/server/index.js
npm run dev
```

Yerel deneme bellekteki boş bir SQLite veritabanıyla başlar. Canlı hesap anahtarı girmeyin. Saatlik özel çalıştırıcı bu denemede yoktur.

## Veri ve hesap

- Tarayıcı ve Worker, web/exchange.js üzerinden Spot ve Testnet için ayrı bekleme süreleri kullanır. 418 ve 429 yanıtlarında Retry-After uygulanır. 451 kaynak kısıtını gösterir. Kimlik doğrulamalı işlemler yalnızca Spot Testnet adresine gidebilir. Belirsiz emir sonucunda kayıtlı kimlik sorgulanır. Yazma isteği otomatik tekrarlanmaz.
- CCXT'nin Python sürümü, bağımsız ve salt okunur Spot doğrulaması için kullanılır. Sunucudaki JavaScript katmanı aynı veri ve hata yönetimi yaklaşımını uygular. Standart altı alanlı OHLCV dizisinde hacim baz varlık cinsindendir. Strateji girdilerinde ise ham dizinin 7 numaralı alanındaki USDT hacmi korunur.
- RSI, 14 değişimle başlar. Saatlik göstergelerde Wilder ortalaması, kısa vadeli giriş kurallarında son 14 değişimin basit ortalaması kullanılır. Düz seride nötr değer 50'dir. Mum teyitleri yalnızca kapanmış verilere dayanır.
- Çoklu sanal hesapta işlem kimliği kapanan mum, parite ve yönden oluşur. Alış maliyetine ücret eklenir. Satıştan ücret çıkarılır. Nakit ve açık maliyetler toplamından gerçekleşen kâr çıkarıldığında hesap değeri işlem öncesiyle aynı kalmalıdır. Eş zamanlı güncellemeler revizyon numarasıyla kontrol edilir. En son 200 kayıt saklanır.
- Yeni girişlerde planlanan kayıp işlem başına 0,40 USDT ve toplam 1,50 USDT ile sınırlanır. Günlük ilk değerlemeye göre 1,50 USDT düşüş yeni girişleri Türkiye saatiyle sonraki güne kadar kilitler. Mevcut pozisyonlar zorla kapatılmaz. Fiyat boşlukları ve saatlik kontroller nedeniyle gerçek simülasyon kaybı bu bütçeyi aşabilir.

## Geçmiş karşılaştırma

```sh
python3 -m venv /tmp/wa-env
/tmp/wa-env/bin/pip install -r scripts/requirements-spot.txt
/tmp/wa-env/bin/python scripts/ccxt-spot.py
python3 scripts/confirmation-history.py /tmp/wa-history --exit
/tmp/wa-env/bin/python scripts/ccxt-spot.py /tmp/wa-history
node scripts/exit-test.cjs /tmp/wa-history
```

Arşivlerin SHA-256 değerleri indirilirken kontrol edilir. 2025 itibarıyla mikrosaniye alanları milisaniyeye çevrilir. Karşılaştırma, sabit dört USDT çifti üzerinde sekiz ayrı ayı kullanır. Aylık sonuçlar birleştirilmiş yıllık getiri sayılmaz. Aynı örneklerle seçenekler değerlendirildiği için bağımsız ileri test gerekir. Eski formasyon raporunun deney düzeni farklıdır.

## Mimari kaynakları

- [CCXT Binance adaptörü](https://github.com/ccxt/ccxt/blob/master/python/ccxt/binance.py) ve [kullanım kılavuzu](https://github.com/ccxt/ccxt/wiki/Manual)
- [Freqtrade sanal emirleri](https://github.com/freqtrade/freqtrade/blob/develop/freqtrade/exchange/exchange.py)
- [Jesse emir modeli](https://github.com/jesse-ai/jesse/blob/master/jesse/models/Order.py) ve [RSI](https://github.com/jesse-ai/jesse/blob/master/jesse/indicators/rsi.py)

## Testnet bağlantısı ve cihaz modu

Özel paneldeki `/api/testnet/health` iki resmî Spot Testnet REST adresinin saat yanıtını sınar. Hesaba erişmez. HTTP 451 alındığında sunucu imzalı istek göndermez. Spot simülasyon ve BTC kapanış kaydı bağımsız kalır.

**Cihazı test et** aynı cihazda Testnet saatini ve resmî WebSocket API bağlantısını doğrular. Kullanıcı kendi Testnet HMAC anahtarını cihazda doğrular. Secret Key tarayıcıda imzalama için kullanılır. Sunucu kasasındaki bilgiler bu akışa aktarılmaz. İsteğe bağlı hatırlama, dışa aktarılamayan Web Crypto anahtarları ile IndexedDB kullanır. Paylaşılan cihazda bu seçeneği kullanmayın. Tarayıcı profiline erişebilen biri cihaz oturumunu kullanabilir.

**Cihazda başlat** açık onayla sunucu otomatik Testnet işlemlerini durdurur. Sunucuda açık pozisyon, bekleyen emir veya artık bakiye varsa geçiş engellenir. Tek cihaz seçimi ve sekme kilidi birlikte uygulanır. Sunucu ve cihaz işlem defterleri ayrıdır. Cihaz ayrı bir 100 sanal USDT bütçesiyle aynı strateji ve risk kontrollerini çalıştırır. Bekleyen emir önce yerel kayda alınır. Bağlantı kesilirse aynı kimlik yalnızca durum sorgusunda kullanılır.

Sekmenin ön planda ve çevrimiçi olması, buluttaki BTC kapanışının güncel olması gerekir. Yenileme sonrası otomatik işlemler için yeniden onay verilir. Cihaz modunu kapatmak bulut işlemlerini kendiliğinden başlatmaz. Tarayıcı verilerini silmek yerel defteri kaybettirir. Cihaz kaybında önce Testnet hesabındaki demo emirlerini kontrol edin.

[Binance Spot Testnet bağlantı adresleri](https://github.com/binance/binance-spot-api-docs/blob/master/testnet/general-info.md) ve [WebSocket API](https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-api.md).
