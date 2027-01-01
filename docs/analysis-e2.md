# AKELMA E2 — izole sanal USDS-M Futures muhasebesi

E2, Spot, E1 Testnet ve emir yürütme yollarından ayrı, yalnız sentetik yerel
olaylarla çalışan bir muhasebe modelidir. Modül ağ, dosya okuma, imzalı API,
`OrderClient`, Testnet veya gerçek emir bağlamaz. Durumlar yalnız bellek içi
sanal araştırma hesabıdır; kalıcı/gerçek hesap bakiyesi değildir.

## Sabit güvenlik sınırları

- Başlangıç sanal anaparası 1000 USDT'dir; bu ayrı bir E2 varsayımıdır, Spot
  bakiyesinden transfer veya ek sermaye değildir.
- Emir başına notional + açılış/kapanış ücreti en çok 50 USDT; en çok 20 açık
  sembol; yeni pozisyon için hacim en az 1 milyon USDT/24h.
- Yalnız izole marjin vardır. Kaldıraç 1–20x aralığında ve seçilen model
  kademesinin sınırına tabidir. Cross Margin, Auto Add Margin, bakiye aktarımı,
  dış sermaye ve başka pozisyondan teminat tamamlama reddedilir.
- `canTrade=false`, `canPromote=false`, `realC7Status=UNKNOWN/ABSTAIN`.
  Gerçek borsa uyumluluğu ve gerçek performans kanıtı `UNKNOWN`'dır.
- Spot profili (1000 USDT, ücret dahil 50 USDT/emir, 20 pozisyon,
  1 milyon USDT/24h hacim) yalnız değişmez bildirimdir; E2 hesabına bağlı
  değildir ve bu modülden yazılamaz.

## Girdi ve olay sırası

`stepVirtualMargin(state, event, rules)` doğrulanmış durum, ardışık `seq`,
benzersiz `eventId` ve `accessTimeMs` bekler; çıktı `state`, `movements`,
`coverage` ve `reasons` alanlarını taşır. Aynı olay kimliği ve aynı içerik
hiçbir hareketi yinelemez. Bir fonlama zamanı/sembolü için ikinci settlement
de muhasebeleştirilmez. Kimlik çakışması, sıra gerilemesi, eksik kanıt ve kural
belirsizliği fail-closed olarak `UNKNOWN`/`ABSTAIN` üretir.

Kabul edilen tek kaynak `synthetic_fixture` kanıt sınıfıdır. E2 veri indirmez
ve OHLC mumlarından fiyat/fill üretmez. Her market alanı bağımsız, birimi ve
olay zamanı/sırası ile saklanır:

| Alan | Birim | Kullanım |
|---|---|---|
| Mark, index, last | `USDT/BASE` | P/L yalnız mark'tan; last mark yerine geçmez |
| Alış/satış derinliği | fiyat `USDT/BASE`, miktar `BASE` | Yalnız açıkça bildirilen fill'i doğrulama |
| Open interest | `BASE` | Ayrı gözlem; marjin formülüne karıştırılmaz |
| Basis | `USDT/BASE` | Ayrı gözlem; mark/index yerine geçmez |
| Fonlama | `fraction_per_interval` ve `fundingTimeMs` | Gerçek settlement zamanı için bir defa hesaplanır |

`MARKET` olayı mark, index, last, bid/ask derinliği, OI, basis ve fonlamayı
ayrı tutar. Yürütülebilir fill yalnız ayrıca bildirilen fill kimliği, miktarı,
fiyatı ve aynı market olayındaki yeterli bid/ask derinliğiyle kabul edilir.
Eksik index, derinlik veya model bakım kademesi, tasfiye fiyatı ya da borsa
eşliği uydurmaz; kapsam `UNKNOWN` olur. Tasfiye fiyatı hesaplanmaz. Model
bakım ihlali yalnız yeterli derinlikle bildirilen `LIQUIDATION` fill'iyle
kapatılabilir; gap kaynaklı teminat aşımı pozisyonlar arası veya Spot
bakiyesinden karşılanmaz.

## İzole muhasebe

Pozisyon miktarı işaretlidir: long için `q > 0`, short için `q < 0`.

- Açılış notional'ı `abs(q) × fillPrice`; izole ilk teminat `notional /
  leverage` (yukarı yuvarlanır).
- Açılış ücreti defterden hemen düşülür. Olası kapanış ücreti ayrı tamponda
  tutulur; teminat ve tampon ayrı alanlardır.
- Açılış maliyeti/notional'ı, ilk ve güncel teminat, ilk ve güncel ücret
  tamponu ayrı ayrı raporlanır. Sınırsız gap kaybı ve doğrulanmış tasfiye kuralı
  olmadığı için `openRiskUsdtExact` sayısal tahmin değil `UNKNOWN`'dır.
- Mark'a göre açık P/L: `q × (mark − entry)`. Last fiyat kullanılmaz.
- Settlement fonlaması: `−q × mark × rate`; o fonlama anında açık olan miktar
  kullanılır. Settlement zamanı, oran ve mark birimi zorunludur.
- Kısmi çıkışta teminat ve tampon miktar oranında çözülür. Realized P/L, ücret,
  fonlama, anapara ve açık teminat ayrı kolonlarda tutulur.
- Ana muhasebe eşitliği:
  `freeCash + isolatedMargin + feeBuffer = initialCapital + realizedPnl -
  feesPaid + fundingNet + liquidationDeficit`.
- İzole açık aşımı `liquidationDeficitUsdtExact` içinde görünür. Serbest nakit
  eksiye düşürülmez; Spot'tan/diğer pozisyonlardan otomatik mahsup olmaz.

Bakım kademeleri yalnız fixture'daki `MODEL_ONLY` kurallarıyla uygulanır.
Bakım oranı ve mahsup her kademede ayrı tanımlıdır; üst sınır eşitliği sonraki
kademeye geçer. Bu sentetik eşikler Binance USDS-M kuralı veya gerçek
tasfiye/fill garantisi değildir.

## Yerel fixture ve doğrulama

`tests/fixtures/analysis-e2-public.json` adı uyumluluk amacıyla korunur;
dosyanın tüm piyasa/kuralları sentetik ve ağsızdır, gerçek kamu verisi değildir.
Sentetik sonuçlar gerçek performans kanıtı değildir. Testler fonlama işareti
ve tekilliğini, kademe sınırını, mark/last ayrımını, fonlama öncesi çıkışı,
derinlik/kural eksikliğini, kısmi çıkış ve gap açığını, defter eşitliğini ve
fiziksel emir/Spot/Testnet bağımlılığı olmadığını denetler.
