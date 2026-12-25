# White Analysis · Spot bağlantısı ve sanal işlem

GitHub Pages yalnızca web klasörünü sunar. Sunucuda kayıtlı hesaplar, Testnet bağlantıları ve zamanlanmış görevler özel paneldedir. Bu depoya hesap verileri, anahtarlar, özel dağıtım ayarları ve oturumlu çalıştırıcılar dahil edilmez.

## Doğrulama

Node.js 24 ile çalıştırın.

```sh
npm test
python3 -B tests/test_terminal_collector.py
npm run dev
```

Yerel deneme bellekteki boş bir SQLite veritabanıyla başlar. Canlı hesap anahtarı girmeyin. Saatlik özel çalıştırıcı bu denemede yoktur.

## Veri ve hesap

- Tarayıcı ve Worker, web/exchange.js üzerinden Spot ve Testnet için ayrı bekleme süreleri kullanır. 418 ve 429 yanıtlarında Retry-After uygulanır. 451 kaynak kısıtını gösterir. Kimlik doğrulamalı işlemler yalnızca Spot Testnet adresine gidebilir. Belirsiz emir sonucunda kayıtlı kimlik sorgulanır. Yazma isteği otomatik tekrarlanmaz.
- CCXT'nin Python sürümü, bağımsız ve salt okunur Spot doğrulaması için kullanılır. Sunucudaki JavaScript katmanı aynı veri ve hata yönetimi yaklaşımını uygular. Standart altı alanlı OHLCV dizisinde hacim baz varlık cinsindendir. Strateji girdilerinde ise ham dizinin 7 numaralı alanındaki USDT hacmi korunur.
- RSI, 14 değişimle başlar. Saatlik göstergelerde Wilder ortalaması, kısa vadeli giriş kurallarında son 14 değişimin basit ortalaması kullanılır. Düz seride nötr değer 50'dir. Mum teyitleri yalnızca kapanmış verilere dayanır.
- Çoklu sanal hesapta işlem kimliği kapanan mum, parite ve yönden oluşur. Alış maliyetine ücret eklenir. Satıştan ücret çıkarılır. Nakit ve açık maliyetler toplamından gerçekleşen kâr çıkarıldığında hesap değeri işlem öncesiyle aynı kalmalıdır. Eş zamanlı güncellemeler revizyon numarasıyla kontrol edilir. En son 200 kayıt saklanır.
- Varsayılan işlem riski özsermayenin %0,5'idir. İzin verilen üst sınır %1, toplam açık risk ve günlük kayıp eşiği %3'tür. Günlük kilit TSİ gece yarısına kadar yeni alışları durdurur. Satış kuralları çalışmaya devam eder. Acil durdurma ise iki yönü de engeller. Gönderilmiş emirleri geri almaz veya pozisyonları kendiliğinden kapatmaz.
- 100 sanal USDT, parite başına en fazla 20 USDT anapara, eşzamanlı en fazla beş pozisyon. İki yönde %0,10 komisyon ve %0,05 kayma ile tahmini net değer hesaplanır. Testnet için işlem kayıtlarındaki gerçekleşen fiyat ve ücretler kullanılır. Son 48 saatlik getirilerin korelasyonu 0,80 ve üstündeyse yeni giriş reddedilir.
- İlk hedef masraf sonrası en az 2R, ikinci hedef en az 3R seviyesindedir. İlk satış yarım pozisyondur. Borsanın en küçük emir kuralları iki parçayı desteklemiyorsa Testnet için tam kapanış denenir. Koruma seviyeleri saatlik kontrol edilir. Fiyat boşluklarında ve veri kesintisinde kayıp planlanan sınırı aşabilir.

## Terminal 3.0

Mevcut JavaScript ve Cloudflare Worker yapısı korunur. GitHub Pages yalnız statik piyasa, yerel simülasyon ve geçmiş test sunar. Özel panelde tek kullanıcı erişimi, D1 ve sunucuya özel yapılandırma gerekir. Sunucu kasası için yönetilen gizli değer WHITE_TESTNET_VAULT_KEY, Base64 kodlu 32 rastgele bayt olmalıdır. Bu değer istemciye verilmez. Aynı anahtar saklanmalıdır. Her kayıtta ayrı rastgele IV ile AES-256-GCM kullanılır. Bölgesel izin, IP ve işlem yetkisi Binance tarafından belirlenir.

- Komuta merkezi canlı mumları Binance Spot veri akışından çizer. Tarayıcıda salt okunur REST ve özel panelde sınırlı /api/market/series desteği vardır. Arşiv etiketi son doğrulanmış kapanışları gösterir. Arşiv işlem kaynağı olamaz.
- web/quant.js içindeki puanlama sadece kapanmış mum kullanır. EMA 9/21, 21/50 ve fiyat/200 toplam 28, RSI 10, MACD 10, Bollinger 6, ATR 6, ADX ve yön 10, VWAP 8, Supertrend 8, BOS veya CHoCH 6, FVG 4, yutan mum veya pinbar 4 puandır. BOS ve CHoCH sırasıyla 20 ve 10 mumluk fiyat kırılımı ve önceki trendle tanımlanır. Puan bir koşul sayacıdır, kâr olasılığı ölçmez. Varsayılan eşik 70'tir. Mevcut giriş stratejilerine ve maliyet filtrelerine ek olarak uygulanır.
- EMA hesapları basit ortalamadan başlar. RSI, ATR ve ADX Wilder düzeltmesi kullanır. VWAP UTC gününe göre USDT hacminin baz hacme oranıdır. Fiyat, miktar ve piyasa emirleri için ondalık adımlar tamsayı aritmetiğiyle denetlenir. MARKET emirlerine fiyat parametresi eklenmez.
- Performans hesabında açık işlemler kazanılmış sayılmaz. Parçalı satışların sonuçları pozisyon kapanana dek biriktirilir. Kayıp yoksa kâr faktörü boş gösterilir. Sharpe için en az 24 saatlik getiri gözlemi gerekir. Risksiz oran sıfır varsayılır ve yıllık katsayı 8760'ın kareköküdür. Geçmiş testin ikinci dönemi bağımsız başlangıç bakiyesiyle çalışır. Saatlik tek parite karşılaştırması çoklu parite portföyünün tam simülasyonu değildir.
- scripts/terminal-collector.py standart Python 3 ile çalışan bağımsız saatlik işçidir. --check seçeneği yalnızca herkese açık Spot verisini doğrular. Normal çalıştırmada özel Site erişimi kontrollü standart girdiden alınır. İstekler yönlendirme takip etmez. Gizli değer komuta, günlük dosyasına veya GitHub'a konmaz.
- Saatin 7. dakikasında bağlı zamanlayıcı özel adresten sabit SHA-256 ile sürümü doğrular. GET /api/health kilit, hata, gecikme ve çalışma bilgisini verir. POST /api/cron son 72 ham satırı 240 kapalı mum ve güncel fiyatla karşılaştırır. GET /api/cloud doğrulaması sonrası önce bağımsız çoklu Spot, sonra etkinse Testnet değerlendirilir. Sonuç belirsizse aynı emri göndermez. Saatlik çalışma zamanlayıcıya, kullanılan platform limitlerine ve erişilebilir verilere bağlıdır. Cihaz Testnet modu sadece etkin sekmede çalışır.
- POST /api/control oturum, aynı köken ve X-WA-Action doğrulamasıyla ayarları ve kilidi günceller. D1 içindeki terminal-policy-v1 kaydı diğer portföylerden ayrıdır. Revizyon denetimi gecikmiş bir açma komutunu reddeder. Acil durdurmadan sonra yeniden başlatma yalnızca etkin olan hesaplara izin verir.
- tests/fixtures/spot-sample.json piyasadan alınan altı paritenin sınırlı test örneğidir. Üretim taraması aktif USDT listesini her seferinde yeniden alır.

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

- [OctoBot Trading](https://github.com/Drakkar-Software/OctoBot-Trading), [OpenBB](https://github.com/OpenBB-finance/OpenBB), [TechnicalIndicators](https://github.com/anandanand84/technicalindicators)
- [Binance filtreleri](https://github.com/binance/binance-spot-api-docs/blob/master/filters.md) ve [herkese açık piyasa verileri](https://github.com/binance/binance-spot-api-docs/blob/master/faqs/market_data_only.md)
- [TradingView Lightweight Charts](https://github.com/tradingview/lightweight-charts) 5.0.9 Apache-2.0 lisansıyla web/vendor altında dağıtılır. Lucide simgelerinin lisansı web/icons.js içindedir.

- [CCXT Binance adaptörü](https://github.com/ccxt/ccxt/blob/master/python/ccxt/binance.py) ve [kullanım kılavuzu](https://github.com/ccxt/ccxt/wiki/Manual)
- [Freqtrade sanal emirleri](https://github.com/freqtrade/freqtrade/blob/develop/freqtrade/exchange/exchange.py)
- [Jesse emir modeli](https://github.com/jesse-ai/jesse/blob/master/jesse/models/Order.py) ve [RSI](https://github.com/jesse-ai/jesse/blob/master/jesse/indicators/rsi.py)

## Testnet bağlantısı ve cihaz modu

Özel paneldeki `/api/testnet/health` iki resmî Spot Testnet REST adresinin saat yanıtını sınar. Hesaba erişmez. HTTP 451 alındığında sunucu imzalı istek göndermez. Spot simülasyon ve BTC kapanış kaydı bağımsız kalır.

**Cihazı test et** aynı cihazda Testnet saatini ve resmî WebSocket API bağlantısını doğrular. Kullanıcı kendi Testnet HMAC anahtarını cihazda doğrular. Secret Key tarayıcıda imzalama için kullanılır. Sunucu kasasındaki bilgiler bu akışa aktarılmaz. İsteğe bağlı hatırlama, dışa aktarılamayan Web Crypto anahtarları ile IndexedDB kullanır. Paylaşılan cihazda bu seçeneği kullanmayın. Tarayıcı profiline erişebilen biri cihaz oturumunu kullanabilir.

**Cihazda başlat** açık onayla sunucu otomatik Testnet işlemlerini durdurur. Sunucuda açık pozisyon, bekleyen emir veya artık bakiye varsa geçiş engellenir. Tek cihaz seçimi ve sekme kilidi birlikte uygulanır. Sunucu ve cihaz işlem defterleri ayrıdır. Cihaz ayrı bir 100 sanal USDT bütçesiyle aynı strateji ve risk kontrollerini çalıştırır. Bekleyen emir önce yerel kayda alınır. Bağlantı kesilirse aynı kimlik yalnızca durum sorgusunda kullanılır.

Sekmenin ön planda ve çevrimiçi olması, buluttaki BTC kapanışının güncel olması gerekir. Yenileme sonrası otomatik işlemler için yeniden onay verilir. Cihaz modunu kapatmak bulut işlemlerini kendiliğinden başlatmaz. Tarayıcı verilerini silmek yerel defteri kaybettirir. Cihaz kaybında önce Testnet hesabındaki demo emirlerini kontrol edin.

[Binance Spot Testnet bağlantı adresleri](https://github.com/binance/binance-spot-api-docs/blob/master/testnet/general-info.md) ve [WebSocket API](https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-api.md).

## 3.1 — İşlem günlüğü (24 Aralık 2026)
BTC bulut ve çoklu Spot sanal portföylerinde, mevcut D1 JSON portföy kaydı içinde atomik ve eklemeli journal tutulur; aynı saat yeniden işlendiğinde mükerrer kayıt oluşmaz. Eski alım/satım kayıtları yalnızca saklanmış alanlardan eşleştirilir; eksik giriş indikatörleri null kalır. Kademeli satışlar bir kapanışta birleştirilir, eşleşmeyen satışlar ayrıca gösterilir. MFE/MAE yalnız gözlem anlarındaki komisyon ve kayma sonrası tasfiye değerinden hesaplanır; intrabar uç değer değildir. Teşhisler kural tabanlı hipotez, faktör atfı korelasyon niteliğindedir. Skor ve risk ayarları otomatik değiştirilmez. GET /api/journal mevcut özel sunucudan son yedi günün raporunu salt okunur sunar. Testnet ayrı kalır; gerçek emir gönderilmez. Özel panelin arka plan çalıştırıcısı ve hash'i değişmez. D1 tek satır boyutu gelecekte çok uzun günlükler için arşivleme gerektirebilir; bir haftalık çalışma için ilave altyapı gerekmez.

## USDT-M Futures sanal portföyü

- `web/futures-strategy.js` Spot’taki sinyal motorunu çağırmadan, bağımsız kapalı mumlarla 1h/4h EMA trendi, 15m/5m trend ve RSI momentumu, 1h ATR ve 15m yutan mum/kırılım formasyonunu değerlendirir. Long/short koşulları ayrı doğrulanır. 5m quote-volume teyidi; her giriş anı için taze bid/ask, spread, USDT derinliği, funding, open interest, basis ve mark-price gözlemi ayrıca zorunludur. Eksik, gelecek zamanlı veya 60 saniyeden eski piyasa verisi `side=0` üretir. İndirici kontrat/mark mumları ve 5m/15m/1h/4h timeframe arşivlerini sağlar; `--market-checks` kalite paketini vermezseniz strateji kasıtlı olarak işlem açmaz.
- `web/futures-engine.js` Spot motorunu değiştirmeyen saf bir simülatördür. Sadece isolated margin ve 1×–20× tam sayı sanal kaldıraç geçerlidir; Cross Margin veya Auto Add Margin ayarını reddeder. Her girişin marjı, açılış ücreti, kapanış/liquidation fee ve üç funding dönemlik maliyet rezervi pozisyon açılırken ayrılır. Rezerv/pozisyon marjı dışında ana hesap, Spot, başka pozisyon veya Futures serbest nakdinden aktarım yapılmaz. %0,5 risk bütçesi, en fazla 20 USDT marj ve %3 TSİ günlük kayıp kilidi geçerlidir. Stop likidasyon fiyatından en az %0,25 uzakta değilse giriş reddedilir.
- Likidasyon yalnız pozisyonun izole özsermayesi `margin + signed mark PnL + accrued funding` bakım marjı ve tahmini likidasyon maliyeti eşiğine gelince değerlendirilir; portföy toplam özsermayesi kullanılmaz. Mevcut pozisyonda her mumun açılış mark fiyatı likidasyon kontrolünden geçmeden stop, trend dönüşü veya yeni sinyal değerlendirilmez. Yeni sanal girişin açılış mark fiyatı aday likidasyon sınırını geçmişse hiç pozisyon açılmaz. Intrabar stop ve likidasyon çakışmasında likidasyon önce uygulanır; boşlukta açılış mark fiyatı kullanılır. Tüm masraflar/rezerv iadesi ve PnL, nakit artışı ve kapanış `realized` değeriyle mutabık tutulur; bakiye sıfırın altına inmez.
- `scripts/binance-futures-history.py`, resmi `data.binance.vision` UM contract, markPriceKlines ve fundingRate arşivlerini ve 5m/15m/1h/4h kontrat serilerini indirir. Mark arşivi ismi `markPriceKlines/{symbol}/{interval}/{symbol}-{interval}-{month}.zip` biçimindedir. Her ZIP checksum doğrulanır; UTC dönem, kapanış, OHLC, zaman dizisi, multi-timeframe hizası ve funding settlement yoğunluğu denetlenir. Funding zamanı küçük milisaniye sapmasıyla gelse dahi 60 saniye tolerans içinde periyodik settlement’a eşlenir; normalize zamanın yanında arşivdeki ham timestamp de saklanır. Gerçek eksik/mükerrer settlement reddedilir. `--market-checks` başına her saat için bid/ask, depth, funding, OI, basis ve gözlem timestamp’leri gerekir; bu paket yoksa veri yüklenir ama emir açılmaz.
- Aynı veriyle 1×, 2×, 5×, 10×, 20× karşılaştırması net getiri, maksimum düşüş, liquidation adedi, komisyon ve funding maliyetini raporlar. Ayrı bulut veri modeli taslağı `drizzle/0002_futures_paper.sql` içindedir: `white_futures_portfolio` ve append-only/benzersiz trade kimlikli `white_futures_ledger`; her iki tablo `workspace + portfolio_id` ile ayrıdır ve Spot tablolarına FK/bağlantı içermez. Bu migration henüz hiçbir veritabanına uygulanmadı; cloud API/çalıştırıcı ayrıca tasarlanıp yetkilendirilmeden kalıcı bulut yazımı etkin değildir. Mevcut yerel kayıt yalnız `white-analysis.futures-paper.v1` anahtarındadır.
- Gerçek arşiv HTTP erişimi bu geliştirme oturumunda DNS nedeniyle sağlanamadı; veri uydurularak backtest sonucu üretilmedi. Sentetik birim testleri yalnız muhasebe/edge-case kontrolüdür, piyasa sonucu değildir. Gerçek veri: `python3 scripts/binance-futures-history.py --symbol BTCUSDT --month 2025-01 --output /tmp/btcusdt-um-2025-01.json --market-checks /path/to/checks.json`. `checks.json` resmi tarihsel piyasa mikro-yapı kayıtlarından ayrı hazırlanmalıdır; yoksa simülatör pozisyonsuz karşılaştırma üretir.
- Gerçek emir, API kimlik bilgisi, Testnet erişimi, canlı yayın, arka plan servis veya ücretli veri kaynağı yoktur. Freqtrade GPL-3.0 ve Jesse MIT lisanslarının kaynak kodu kopyalanmamıştır; simülasyon davranış referansları lisans uyarınca belgelenmiştir.
- Kaynak incelemesi: [Freqtrade backtest](https://github.com/freqtrade/freqtrade/blob/develop/freqtrade/optimize/backtesting.py) funding ve mark-price mumlarını ayrı veri tipleri olarak yükler ve liquidation hesabını borsa adaptörüne/leverage tier’larına bırakır; [Jesse `Position`](https://github.com/jesse-ai/jesse/blob/master/jesse/models/Position.py) backtest modeli isolated long/short liquidation seviyesini başlangıç marj oranı ve %0,4 maintenance varsayımıyla hesaplar. Bu simülatör aynı veri ayrımını ve izole pozisyon kavramını izler, fakat kendi bakiye eşitliği, sabit ilk kademe ve funding hesabını uygular; kaynak kod kopyalanmamıştır. Referans projelerin lisansları ayrı tutulur: [Freqtrade GPL-3.0](https://github.com/freqtrade/freqtrade/blob/develop/LICENSE) ve [Jesse MIT](https://github.com/jesse-ai/jesse/blob/master/LICENSE).
- Doğrulama: `node --test tests/futures.test.cjs` ve `python3 -B tests/test_futures_history.py`. Kaldıraç 1–20 aralığı, 10×/20× long-short likidasyon sınırları ve eksik contract/mark/funding verisi ayrı test senaryolarıdır. Gerçek arşivli çalışma: `python3 scripts/binance-futures-history.py --symbol BTCUSDT --month 2025-01 --output /tmp/btcusdt-um-2025-01.json`, sonra JSON’u Futures paneline yükle.
