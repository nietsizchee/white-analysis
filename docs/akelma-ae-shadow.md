# AKELMA A–E çevrimdışı entegrasyon adayı

Başlangıç noktası E3, `d6237930f390639507fd5758ce2a1ceb92d745ea`. Bu dalın çıktısı yalnız yerel bir test ve inceleme ortamıdır. Web uygulamasına rota, cron, ortam değişkeni, migration veya canlıya geçiş anahtarı eklenmez. Eski motorun yazma yolu korunur. Test verileri kârlılık veya yayın onayı sağlamaz.

## Yerel tekrar

Depo kökünde Node 24 ve Python 3.12 ile çalıştırın. Paket kurulumu, hesap ve API anahtarı gerekmez. Ağ erişimi kapalı ayrı bir çalışma kopyası kullanın.

```sh
node scripts/build.mjs
node --check dist/server/index.js
node --experimental-vm-modules integration/akelma/check-worker.mjs
node integration/akelma/inventory.mjs
node integration/akelma/preview.mjs
node integration/akelma/preview.mjs --fixture
node --test --test-concurrency=2 --test-reporter=tap tests/*.test.cjs
python3 -B -m unittest discover -s tests -p 'test_*.py' -v
```

Argümansız önizleme `DISABLED` döndürür. Sadece tek `--fixture` seçeneği tanınır. Diğer seçenekler çıkış kodu 2 ile engellenir. İç kontrol hatası kod 1 üretir. `--fixture` geçici bir dizinde salt okunur içerikli bir HTML dosyası bırakır. Konsolun gösterdiği yerel dosyayı çevrimdışı açabilirsiniz. Geçici kanıt ve SQLite dizinleri çalışmanın sonunda kaldırılır. `canTrade`, `canPromote`, `liveLearning`, `scheduler` ve `canChangePolicy` daima false değerindedir.

## Sınırlar ve veri sözleşmesi

| Katman | Girdi ve denetim | Çıktı ve sınır |
|---|---|---|
| A, mevcut motor | Sabit yerel piyasa örneği, sahte D1 ve yerel Worker | Karar, portföy, risk, geçmiş, cron tekrarı ve hızlı çıkış sonuçları önizleme öncesi ve sonrasında karşılaştırılır. |
| Worker | Varsayılan fetch 404 döner. Yalnız test kurucusu isteğe özel tek kullanımlık sahip kanıtı, GET, tek scope, sayfa sınırı ve beklenen cursor kabul eder. | D1 → B5 → B2. Salt okunur SQLite kaynağına izinli SELECT sorguları test düzeneğinde iletilir. Worker grafiğinde SQLite, Node modülü ve zamanlayıcı bulunmaz. |
| B ve C | B1/B3 raporları, B4 yeniden denetimi, B5 zinciri ve ayrı ileri kayıt örneği | C1 etiket erişimi ve skor tanımı eksikken çekimser kalır. C2 ve C6 boş kanıtla denenir. C3–C5 kendi testleri ve envanterde incelenir. Gerçek C7 UNKNOWN/ABSTAIN kalır. |
| D1 → D2 | D1 analysis görünümündeki özet iç B2 sayfasına aittir. Yeni zarflar ortak `analysis-data-contract-v1` / `sorted-key-json-utf8-v1` sözleşmesiyle ham ve kanonik hash'leri ayrı kapsamlarda bağlar; D2 bu sözleşmeyi doğrular. | Yalnız sentetik sürüm `akelma-d1-b5-fixture-chain-v1` tüm özgün zarfları korur. Sayfa, sıra, zaman, kapsam, içerik, kayıt sayıları ve alındı doğrulanır. Sözleşmesiz eski zarflar/fixture zincirleri özgün yolla okunur; eski hatalı analysis eşleşmesi hâlâ reddedilir. Sentetik zincir gerçek kaynak olarak kaydedilirse reddedilir. |
| D2 → D3 | Tek kullanımlık yerel test imzası ve ham baytlar | İmza doğrulansa bile ileriye dönük gerçek kanıt oluşturulmaz. D3 ABSTAIN döner. Ayrı B5 testleri SQLite üzerinde çitlemeli CAS, yeniden açma, tek tahmin ve vadesinde tek skor kontrolü yapar. |
| D4 → D5 | 1000 USDT, ücret dahil 50 USDT, 20 pozisyon, asgari 1 milyon USDT 24 saatlik hacim | Doğrulanmış derinlik yoksa 13 defterde de dolum ve kazanan yoktur. Defter, piyasa ve sembol başına derinlik kimliği tek yönlü saklanır. On üç defterin tüm bellek durumunu diskten sürdürme yetkisi yoktur. |
| D6 ve E | Kilitli nihai örneklem, E1 yerel sahte saat yanıtı, E2 izole 1x örneği, E3 geçici SQLite yedeği | Nihai örneklem okunmaz. Spot bağlantısı ve transfer yoktur. İki farklı hedefe geri yükleme ve bozuk manifestin reddi sınanır. |

`inventory.mjs` modül başına dışa açılan işlevleri, sürüm sabitlerini, SHA-256 değerini ve bağımlılıkları listeler. Node bağımlılığı görülmemesi tek başına Worker uyumluluğu göstermez. `check-worker.mjs` yalnız beş ESM dosyasını (`worker.mjs`, D1, B5 route, B2 ve ortak `analysis-data-contract.mjs`) Web API bağlamında bağlar. Gerçek Cloudflare çalışma ortamı ve gerçek cihazda görsel kabul ayrıca gereklidir. CSS testi yalnız yerleşim kurallarını sınar.

## Geri dönüş ve sonraki aşama

Önizlemeyi sonlandırın ve yalnız onun oluşturduğu geçici HTML dizinini kaldırın. Temiz bir kopyada E3 başlangıç kodunu seçip derleme ve taban testlerini yineleyin. Üretim için kaynak, arşiv, yetki, profil, veri mutabakatı ve geri yükleme ayrı ayrı kanıtlanmadan dağıtım yapılmamalıdır. Gerçek veriye geçiş ayrı bir tasarım ve inceleme gerektirir. Test için kullanılan kimlik, imza, sabit scope ve veri yolu bu amaçla kullanılamaz.
