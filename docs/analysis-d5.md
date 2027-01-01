# AKELMA D5 — 13 bağımsız strateji defteri ve temel veri katkısı

D5, C7.1 defter sırasını ve C3.1'in önceden dondurulmuş on şablonunu değiştirmeden yalnız çevrimdışı gölge araştırması yapar. Canlı emir, portföy bağlantısı, Testnet, ağ çağrısı, sıralama, kazanan seçimi, terfi veya politika güncellemesi yoktur. `canTrade=false`, `canPromote=false` ve gerçek C7 sonucu `UNKNOWN` olarak kalır.

## Defter ve karar sözleşmesi

`D5_LEDGER_IDS`, doğrudan `C7_1_LEDGER_IDS` değerini kullanır ve sırası şöyledir: `champion`, C3.1'de kayıtlı on `hypothesisId`, `dca`, `grid`. Şablonlar yeni nesneye çevrilmez; aynı dondurulmuş C3.1 nesneleri ve hash'leri kullanılır. Her defter `createD4LotState()` ile ayrı 1000 USDT sanal sermaye alır. Nakit, lot ve derinlik haritası defterler arasında paylaşılmaz.

`decide(frozenPolicy, asOfContext, ownState)` yalnız D5 kataloğundaki dondurulmuş politika nesnesini ve o `ledgerId` için oluşturulmuş kendi durumunu kabul eder. Hazır emir listeleri karar kanıtı değildir ve reddedilir. K anahtarı `(experimentId, scanTime, symbol)`; `decisionTimeMs` ayrı tutulur. Aynı K ve aynı karar zamanı tekrarı aynı karar nesnesini döndürür; aynı K için farklı karar zamanı `ABSTAIN` olur.

C3.1 koşulları, şablonun kendi `conditions` listesinden değerlendirilir. `evaluateFrozenTemplate` yalnız kontrollü sentetik örnekler için koşul değerlendirmesidir; tek başına piyasa kanıtı veya bilimsel sonuç değildir. Gerçek girdide D2'nin doğrulanmış prospective zarfı olsa bile D5, ham veriden bağımsız C1 gösterge türetimi mevcut olmadıkça `UNKNOWN` verir. Eksik/çelişkili gösterge, kanıt, sonraki ret kapısı, nakit veya sıralama bilgisi hayali `wouldBuy` sonucuna dönüştürülmez.

Champion'ın canlı özel sürümü/parity'si bu kodda doğrulanmadığı için daima `UNKNOWN` kalır. DCA yalnız kendi 1000 USDT defterindeki serbest nakdi kullanır; dış sermaye katkısını reddeder. Grid satış niyeti ancak aynı defterde yeterli sahip olunan lot varsa üretilebilir. Sentetik kararlar yalnız D4 sanal icraya verilebilir; bunlar gerçek kanıt, sinyal veya emir değildir.

## D4 ortak sanal icra ve derinlik ayrımı

`runD5TournamentScan` C7.1 sırasındaki 13 doğrulanmış D5 kararını ister. Her niyet, D4'ün doğrulanmış prospective kitabında ayrı D4 lot durumu ve ayrı defter-yerel derinlik tüketimiyle simüle edilir. Aynı defterin bir karardan üretilen alt-niyetleri D4'e tek dilimli toplam olarak verilir; örneğin iki `0.6` alt-niyet, görünür `1.0` ask miktarını aşamaz. Diğer defterin aynı doğrulanmış kitabı ayrı sanal defter olarak kullanması, ilk defterin tüketimini paylaşmaz.

Bir ledger aynı snapshot'ı sonraki yeni K'de tekrar kullanamaz. Yeni snapshot için D4'ün D2 kaynak, zaman ve sıra doğrulamasından geçmiş, ilerlemiş kitap gerekir. Aynı olayın tam tekrarı önceki sonuçtur ve yeniden tüketim yaratmaz. D4 sabitleri her defter için 1000 USDT başlangıç sermayesi, masraf dahil en fazla 50 USDT alış, en fazla 20 pozisyon ve yeni alış için en az 1 milyon USDT 24 saatlik hacimdir. Fill, nakit ve lot değişimi yalnız D4'ün doğrulanmış kitap/sanal icra sonuçlarından gelir.

## C6 temel veri katkısı

`validateD5FundamentalFreshness` pilot yaş sınırlarını uygular: fiyat/kur 60 saniye, günlük bilgi 36 saat, arz 7 gün, duyuru kontrolü 24 saat. Özellik ayrıca asset, network, contract, sembol eşlemesi, geçerlilik aralığı, kaynak kimliği, birim ve olay/edinim/karar zamanı taşımak zorundadır. USD değeri için bağımsız, doğrulanmış `USD/USDT` dönüşümü gerekir; ters kur kabul edilmez.

D2 D1 okuyucu kanıtı sayfa/kitap içeriğini doğrular; mevcut D2 `sourceProof` temel veri ham kayıtlarını taşımadığı veya onlara bağlamadığı için D2 hash'i/OK bayrağı temel özellik kanıtı sayılamaz. Bu nedenle `validateD5FundamentalFeature` ham temel kayıt bağı kanıtlanmadıkça `UNKNOWN` döndürür. `evaluateD5FundamentalContribution` sağlanan B4→C1 label transferini, teknik ve birleşik B4 replay'ini, B4 inference'ı ve purged fold'ları yeniden çalıştırır; fakat bağımsız temel ham kayıt zinciri ve kilitli, geçmişten öğrenen holdout yokken sonucu `ABSTAIN`, bilimsel durumu `UNKNOWN` tutar. Çağıranın `success`, `verified`, olasılık override'ı veya holdout bayrağı bu kararı değiştirmez. Teknik-only ve teknik+temel metrikleri uydurulmaz.

## Kullanım sınırları

Yalnız deterministik yerel fixture'larla test edilir. Ücretli veri, dış ağ, D1 yazımı/veritabanı, ana veya hızlı portföy, gerçek emir, otomasyon, Testnet, canlı site, `main`, Dark Analysis ve D6 kapsam dışıdır. D5 sonuçları araştırma/gölge amaçlıdır; politika, ağırlık, kazanan veya ticaret kararı üretmez.
