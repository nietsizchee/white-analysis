# AKELMA D2 — zaman standardı ve piyasa kanıt bankası

D2, doğrulanmış D1 dışa aktarım zarfını ve önceden yetkilendirilmiş kaynak
makbuzunu yerel, eklemeli bir kanıt deposunda birleştirir. Ağ istemcisi yoktur.
`archive` ve `prospective` kayıtları ayrı `archive.jsonl` ve
`prospective.jsonl` dosyalarına yazılır; yinelenen aynı paket yeni kayıt
eklemez. Her kayıt kaynak kimliği, imzalı request/sequence, gönderim/alım
zamanı, ham D1 zarf hash'i, lisans, parser sürümü, revision, archive checksum,
sembol evreni ve sabit olmayan `availableAt`/`retrievedAt` alım zamanlarını
ayrı tutar. Dosya kayıt hash'i bozulursa okuma/ekleme hata verir.

## Kaynak ve edinim ispatı

`ingest(rawBytes, receipt)` UTF-8 D1 JSON zarfını şu açılardan doğrular:
D1 sürümü/status ve salt-okunur yetenekler, scope, ilk sayfa/cursor durumu,
`SELECT_ONLY`, `rawBytes.bytes` SHA-256, canonical page hash, paging ve
edinim zamanı. D1'in `exactSnapshot=false` sınırı korunur; eksik veya devam
eden sayfa `UNKNOWN` olur. Bir sayfanın `done=true` demesi, önceki sayfaları
görmeden çok sayfalı zinciri tamamlamaz.

Receipt `rawSha256` alanı tüm D1 zarfının hash'idir. Ed25519 imzası, bu hash'i,
bağımsız `sourceId`/key ID'yi, `requestId`, `sourceSeq`, lisansı, parser
sürümünü, revision'ı, arşiv checksum/revision alanlarını ve tarihli sembol
evrenini kapsar. İmza anahtarı yalnız yerel `trustedSources` registry'sinden
kabul edilir; receipt içindeki `verified` veya hash alanı tek başına kanıt
değildir. Registry her kaynağın `synthetic` niteliğini açıkça belirtmelidir.
İzinli lisans ve imzalı, yakın zamanlı edinim makbuzu zorunludur.
Geçmiş archive paketi bugünkü gerçek `receivedAt` ile kaydedilir; arşivdeki
piyasa zamanı değiştirilmez ve geçmişte edinilmiş gibi gösterilmez.

Archive checksum, D1 zarfındaki doğrulanmış ham sayfa hash'iyle eşleşmelidir.
Sonraki archive revision, önceki revision ve önceki ham sayfa checksum'ına
bağlanır. Her kaynak için sequence 1'den başlar ve archive/prospective
arasında ortaktır. Bir sequence boşluğu bulunduğunda sonraki kayıtlar da
o kaynak için `UNKNOWN` kalır; bilinmeyen sembol metadata'sı veya geç
revision da `UNKNOWN`, checksum/imza çelişkisi `BLOCKED` olur. Revision'lar
append-only kalır, eskileri güncellenmez. Archive ve prospective bucket'ları
birbirine taşınamaz. Archive verisi prospective tahmin oluşturmaz:
archive C7 durumu `ABSTAIN`, gerçek C7 durumu ise `UNKNOWN` kalır.

## Veri sözleşmesi ve eski zarflar

Yeni D1 zarfları `dataContract` alanında
`analysis-data-contract-v1` sürümünü, `sorted-key-json-utf8-v1`
kanonikleştirmesini ve ayrı `rawSource` / `canonicalData` SHA-256 kapsamlarını
taşır. D2 sözleşmeli zarflarda ham bayt hash'ini, kanonik sayfa hash'ini,
sürüm/kanonikleştirme/algoritma alanlarını ve kapsamların çakışmamasını birlikte
doğrular. Ham ve kanonik hash'lerin yer değiştirmesi, yanlış kapsam/sürüm veya
sentetik etiket uyuşmazlığı `BLOCKED` olur. `view=analysis` zarfında dış zarf
kapsamı (`d1_wrapped_b2_page_canonical_json`) iç B5 sözleşmesi
(`b2_export_page_canonical_json`) ile eşleşmeli ve kanonik hedef iç B2
sayfasıdır; böylece D1'in iç sayfa özeti ile D2'nin doğruladığı içerik aynı
hale gelir. Sentetik sözleşmeli sayfa veya fixture zinciri, kaynak registry'si
gerçek (`synthetic=false`) işaretliyse kanıt üretemez
(`synthetic_source_mismatch` / `fixture_source_required`).

`dataContract` içermeyen eski D1 zarfları, fixture zincirleri, receipt imzaları
ve store kayıtları önceki UTF-16 anahtar sıralı doğrulama yoluyla okunmaya
devam eder. Sözleşmesiz eski `view=analysis` zarfı hâlâ tüm gövdeyi hash eden
eski yola girdiği için özgün `d1_page_hash_mismatch` davranışını korur; bu
zarf D2 tarafından güvenilir sayılmaz. Kayıtlar sözleşme sürümü ve hash
kapsamlarını (`dataContractVersion`, `rawHashScope`, `canonicalHashScope`)
alanlarında taşır. Tüm sentetik testler bu sözleşmeyi ve eski uyumluluğu
kapsar.

## UTC zamanı ve mumlar

İç zaman birimi UTC tamsayı mikrosaniyedir. Sayısal epoch değerleri kaynağın
açık `ms`/`us` birimiyle verilir; ISO zaman dizgisi `Z` veya açık UTC offset
taşımalıdır. Ofsetsiz saat ve bilinmeyen `-00:00` reddedilir. Binance Spot
arşiv mikrosaniyeleri ve REST milisaniyeleri kayan nokta ya da yuvarlama
yapılmadan korunur.

Kaynak birimindeki ham inclusive close ile exclusive end ayrı alanlardır:
exclusive end, yalnızca kendi kaynak biriminde bir kez `inclusive + 1`
hesaplanır. `adaptC21` C2.1 için exclusive end verir; `adaptC22` C2.2'ye ham
inclusive close değerini verir. İki yol `exclusiveEndUs` üzerinde aynı son
kapalı mumu gösterir. Açık/gelecek mumlar `ABSTAIN`; eksik mumlar `UNKNOWN`;
aynı açılış zamanındaki çelişkili revision `BLOCKED` olur. Tam UTC hizalı
1m/5m/1h serilerinden yalnız tam grup halinde 15m/4h birleştirilir. Eksik
volume sıfır yapılmaz.

## Sembol evreni ve risk sabitleri

Tarih damgalı metadata list/delist, rename, lot size, tick size, min notional,
24 saatlik USDT hacmi ve quote sürümünü taşır. Eksik volume `UNKNOWN` kalır;
ölçülmüş 999999 USDT, yeni alış araştırma kapısını kapatır ama açık pozisyon
izlemesini sürdürür. Hacim en az 1000000 USDT, 1000 USDT başlangıç sermayesi,
ücret dahil en çok 50 USDT/emir ve en çok 20 pozisyon sabit protokol
değerleridir. D2 sonuçları araştırma kapısıdır; `canTrade=false` ve
`canPromote=false` değişmez.

## Order book

Snapshot ve diff yalnız imzalı prospective D1 sayfasındaki aynı snapshot/diff
içeriğiyle eşleşirse kaynak ispatı alır; caller `verified=true` yeterli
değildir. Diff `U/u/pu` sıra zincirindeki boşluk, restart, duplicate/conflict
ve crossed bid/ask reddedilir. Boş taraf, eksik depth veya yetersiz görünür
likidite `UNKNOWN` olur. Book sweep sonucu en fazla indicative bir maliyet
hesabıdır ve daima `ABSTAIN`, `executionEvidence=false`, `realFill=false`
döner. OHLC'den fill türetilmez.

## Yalnız yerel import ve test

Importer yalnızca kullanıcı tarafından sağlanan paket, önceden
yetkilendirilmiş yerel registry ve yerel store dizinini okur; ağ çağrısı
yapmaz:

```sh
node scripts/analysis-d2-import.mjs --package PACKAGE.json --registry TRUSTED-SOURCES.json --store LOCAL-D2-STORE
```

Test fixture'ları sentetiktir; canlı site, D1 veritabanı, portföy, Testnet,
gerçek emir, otomasyon, ücretli servis veya dış kaynak erişimi yoktur. Format
ve regresyon kontrolleri:

```sh
node --test tests/analysis-d2.test.cjs
npm test
python3 -B -m unittest discover -s tests -p 'test_*.py'
```
