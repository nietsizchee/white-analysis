# AKELMA C7.2 — Eşit Sermayeli Strateji Performansı ve Risk Karşılaştırması

## Amaç ve kapsam

C7.2, C7.1 turnuva sözleşmesini yeniden yazmadan çağırır; ham girdiden C7.1 raporunu
yeniden üretir, protokol/kanonik/kanıt hash'lerini ve 13 bağımsız defteri doğrular ve her
defter için performans/risk ölçümlerini ayrı hesaplar:

- Gerçekleşmiş net P/L, gerçekleşmiş brüt P/L, komisyon ve kayma ayrı
- Açık pozisyonlar, doğrulanmış mark-to-market gerçekleşmemiş brüt/net P/L
- Net expectancy, kazanma oranı, profit factor, işlem sayısı
- Açık ve kapanmış maliyet tabanı
- Doğrulanmış mark-to-market özsermaye üzerinden maksimum drawdown
- Maruziyet (gross exposure / özsermaye)
- Gerçekleşme/kapsam ve unknown ölçümler

Bu checkpoint yalnız çevrimdışı araştırma raporudur. Sıralama, kazanan, promosyon, ağırlık
değişikliği, yatırım sinyali veya gerçek emir üretmez: `ranking=null`, `winner=null`,
`promotion=false`, `weightChange=false`, `order=null`, `canTrade=false`.

Modül: `server/analysis-c7-2-equal-capital-performance.mjs`
Testler: `tests/analysis-c7-2-equal-capital-performance.test.cjs`

## C7.1'in yeniden kullanımı ve bütünlük doğrulaması

C7.2, `analysis-c7-1-equal-capital-tournament.mjs` modülünü yeniden yazmaz; onu
`evaluateC7_1` olarak çağırır. C7.1 raporu her çağrıda ham girdiden yeniden üretilir ve
şunlar doğrulanır:

- `verifyC7_1CanonicalHash` ile kanonik hash
- C7.1 sürümü, protokol hash'i (`C7_1_PROTOCOL_HASH`), icra sözleşmesi hash'i
- 13 defter kimliği, eşit 1000 USDT başlangıç, ortak 50 USDT/emir ve 20 pozisyon sınırı
- Defter kaynak/version/strategy kimlikleri ve muhasebe kimliği
- Aynı dönem, evren, olay penceresi ve ortak kurallar (`COMPARABLE`)

C7.1 ortak sözleşmesi korunur: 1000 USDT başlangıç, 50 USDT/emir toplam giriş maliyeti,
20 eşzamanlı pozisyon, ortak dönem/evren/olaylar, lot/tick/minNotional ve
komisyon/spread/kayma/derinlik kuralları. Farklı kaynak protokolleri eşdeğer sayılmaz.
Uyumsuz protokol, eksik defter veya farklı gözlem penceresi `NOT_COMPARABLE` ve `ABSTAIN`
olur.

## C7.1 manifest/hash ve gerçek kaynak ayrımı

C7.1 manifest/hash doğrulaması yalnız bütünlük kontrolüdür; bağımsız gerçek kaynak kanıtı
değildir. C7.2 bu nedenle:

- `synthetic=true` fixture sonuçlarını ayrı etiketler: `syntheticFixtureLabel=FIXTURE_SYNTHETIC`,
  `performanceStatus=FIXTURE_SYNTHETIC_COMPUTED` (tam hesaplanabildiyse),
  `marketPerformanceAreReal=false`, `scientificEvidence=false`.
- Gerçek piyasa performansı için bağımsız kaynak doğrulaması yapmaz:
  `realMarketPerformanceStatus=UNKNOWN`, `marketPerformanceAreReal=false`,
  `independentRealSourceVerification=false`. `synthetic=false` girdide C7.1 manifest'iyla
  `VERIFIED_OFFLINE_RAW_SOURCE` elde edilmiş olsa bile C7.2 `ABSTAIN` verir
  (`real_market_source_not_independently_verified`) ve defter performansı göstermez.
- Çağıranın `verified`, `hash`, `status`, `results`, `performance`, `metrics`,
  `realMarketPerformanceStatus`, `ranking`, `winner` gibi iddialarını yalnız
  `ignoredCallerClaims` altına yazar; `callerClaimsTrusted=false`.

## İşlem tanımı ve kısmi kapanışlar

İşlem tanımı sabittir (`C7_2_TRADE_DEFINITION`):

> Bir kapanmış işlem, kapalı miktar gerçekleştiren her dolu satış emridir (exit fill).
> Kısmi satışlar ayrı gerçekleşmiş exit işlemleridir ve her biri bir kez sayılır; kalan
> açık miktar kapanmış işlem veya gerçekleşmiş kâr sayılmaz.

- Kısmi kapanış ile kalan açık pozisyon çift sayılmaz: kapanan miktarın net P/L'i bir kez
  gerçekleşmiş sayılır, kalan miktar açık pozisyon olarak ayrı izlenir.
- Açık pozisyonun gerçekleşmemiş P/L'i gerçekleşmiş net P/L'e eklenmez.
- Kazanma/kaybetme sınıfı her exit işleminin komisyon ve kayma sonrası net P/L'ine göre
  belirlenir.

## Maliyet, brüt/net P/L ve maliyet tabanı

- **Spread fill fiyatındadır**: alış `asks`, satış `bids` derinliğinden miktar ağırlıklı
  ortalama fiyatla doldurulur. Spread ayrıca ikinci kez düşülmez
  (`spreadDoubleCounted=false`, `extraSpreadDeduction=false`).
- **Brüt P/L** = satış brüt geliri − alış brüt maliyeti (fill fiyatları üzerinden).
- **Net P/L** = brüt P/L − komisyon − kayma; C7.1 gerçekleşmiş net P/L ile uzlaştırılır.
- **Komisyon ve kayma ayrı gösterilir**: kapanmış ve açık pozisyonlar için alış/satış
  komisyonu ve kayması ayrıştırılır; toplamları C7.1 defter toplamlarıyla doğrulanır.
- **Maliyet tabanı**: açık pozisyon maliyet tabanı (`openCostBasisUsdt`), kapanmış giriş
  maliyet tabanı (`closedEntryCostBasisUsdt`) ve toplam giriş maliyet tabanı
  (`totalEntryCostBasisUsdt`) ayrı raporlanır. Alış maliyet tabanı brüt tutar + alış
  komisyonu + alış kaymasıdır.

## Mark-to-market ve özsermaye

Mark yalnız doğrulanmış olay kotasyonunun **en iyi bid** fiyatından gelir; OHLC veya
kanıtlanmamış fiyat kullanılmaz. Kotasyon yaşı `quoteMaxAgeMs` (60000 ms) sınırını aşarsa
mark eski (`mark_stale`), hiç yoksa eksik (`mark_missing`) sayılır.

- Gözlem noktaları, kabul edilmiş piyasa olaylarının `decisionTime` anlarıdır. Her gözlemde
  C7.1 önek raporu yeniden üretilir; açık pozisyonlar doğrulanmış bid mark ile değerlenir.
- `özsermaye = serbest nakit + rezerve + açık pozisyon mark değeri`.
- Açık pozisyonun gerçekleşmemiş brüt P/L'i = mark değeri − giriş brüt maliyeti;
  gerçekleşmemiş net P/L'i = mark değeri − açık maliyet tabanı (giriş komisyonu/kayması
  dahil). Açık pozisyon için varsayımsal çıkış komisyonu/kayması düşülmez.
- `equityIdentityVerified`: son özsermaye = 1000 + gerçekleşmiş net P/L + gerçekleşmemiş
  net P/L.
- **Maksimum drawdown** yalnız tüm gözlemlerde markı doğrulanmış özsermaye eğrisinden
  hesaplanır: `(zirve − özsermaye) / zirve`. Herhangi bir gözlemde açık pozisyonun markı
  eksik/eskiyse drawdown **UNKNOWN** olur; kısmi eğriden drawdown uydurulmaz.
- **Maruziyet**: her gözlemde `açık mark değeri / özsermaye`; maksimum ve ortalama yüzde
  yalnız tüm gözlemlerde mark doğrulanmışsa raporlanır.
- **Mark kapsamı**: `markCoverageRatio = bilinen gözlem / toplam gözlem`; unknown gözlem ve
  nedenleri (`mark_stale`, `mark_missing`, `mark_time_invalid`, önek kanıtı yok) listelenir.

## Ölçümler ve sıfır payda politikası

Her defter için ayrı raporlanır:

- `realizedNetPnlUsdt`, `realizedGrossPnlUsdt`, `feesClosedUsdt`, `slippageClosedUsdt`
- `openPositionCount`, `openCostBasisUsdt`, `openMarkValueUsdt`, `unrealizedNetPnlUsdt`,
  `unrealizedGrossPnlUsdt`
- `finalEquityUsdt`, `equityIdentityVerified`
- `tradeCount`, `winningTradeCount`, `losingTradeCount`, `breakEvenTradeCount`
- `winRatePct`, `netExpectancyUsdt`, `profitFactor`
- `maxDrawdownPct`, `maxDrawdownUsdt`, zirve/dip özsermaye ve zamanları
- `exposureMaxPct`, `exposureAveragePct`, `exposureObservationCount`
- `fillCoverageRatio` (dolu emir / gönderilen emir), kapsam nesnesi, unknown/rejected emir
  sayıları ve `unknownMeasurements`

Sıfır örnek veya sıfır payda durumunda değer UYDURULMAZ:

- Kapanmış işlem yoksa: `winRatePct=null`, `netExpectancyUsdt=null`, `profitFactor=null`,
  durum `UNKNOWN`, neden `zero_trade_sample`.
- Kayıp işlem yoksa: `profitFactor=null`, durum `UNKNOWN`, neden `zero_loss_denominator`.
- Gönderilen emir yoksa: `fillCoverageRatio=null`, durum `UNKNOWN`, neden
  `zero_submitted_orders`.
- Tüm bu ölçümler `unknownMeasurements` listesinde ayrıca gösterilir.

Sentetik fixture'da marklar ve maliyet uzlaşması doğruysa sıfır örnek ölçümleri
`UNKNOWN` olarak işaretlenir ve raporun genel durumu yalnız bu nedenle bozulmaz; gerçek
piyasa performansı yine `UNKNOWN` kalır.

## Eksik kanıt, zaman sızıntısı ve çelişki politikası

C7.1'in kuralları korunur ve C7.2'ye aktarılır:

- `K/scanTime/decisionTime/scope/cutoff` ve `eventTime/asOf/availableAt` zinciri ihlali
  (`future_evidence`, `time_order_invalid`, `future_evidence_after_cutoff`,
  `event_outside_period`, `event_scope_mismatch`, `quote_stale`) C7.2'de `ABSTAIN` olur.
- Eksik derinlik/OHLC/çağıran fiyatı C7.1'de `ABSTAIN` üretir; C7.2 performans ölçümü
  üretmez.
- Eksik/eski mark C7.1'de `OK` olsa bile ilgili ölçümleri `UNKNOWN` yapar ve C7.2'yi
  `ABSTAIN` durumuna çeker (`mark_evidence_unknown`); defterlerde bilinen gerçekleşmiş
  ölçümler korunur, uydurma drawdown/özsermaye yoktur.
- Protokol/eşit koşul uyumsuzluğu `NOT_COMPARABLE` ve `ABSTAIN` olur; kıyaslanamaz
  defterler için performans ölçümü üretilmez.
- `markOverrides`, `metricOverrides`, `performanceOverrides`, `ranking`, `winner`,
  `promotion`, `weightChange`, `holdoutUnlock`, `testSetUnlock`, C6 kullanımı ve benzeri
  alanlar `c7_2_override_or_forbidden_field`, `holdout_or_test_unlock_forbidden` veya
  `c6_contribution_not_verified_real_source` ile reddedilir.
- Holdout/test kilidi korunur; bu modül holdout veya test setine erişmez.

## Çıktı ve hash

Rapor `protocolHash` (`C7_2_PROTOCOL_HASH`), `sourceProtocolHash`
(`C7_1_PROTOCOL_HASH`), `executionContractHash`, `evidenceHash` ve `canonicalHash` içerir.
`verifyC7_2CanonicalHash(report)` kanonik hash'i doğrular. Hash girdi olay sırasından
bağımsızdır ve tekrarlanabilirdir. `C7_2_SAFETY` ve rapor alanları; sıralama, kazanan,
promosyon, ağırlık değişikliği, sinyal, gerçek emir, canlı ağ, D1 yazımı, Testnet, ücretli
servis ve deploy olmadığını garanti eder.

## Testler

`tests/analysis-c7-2-equal-capital-performance.test.cjs` şunları kapsar:

- C7.1 raporunun ham girdiden yeniden üretilmesi, protokol/kanonik/kanıt hash doğrulaması,
  13 eşit sermayeli defter ve ortak sözleşme
- Pozitif ve negatif işlemlerde net expectancy, kazanma oranı, profit factor, brüt/net P/L,
  komisyon/kayma ayrımı ve drawdown
- Kısmi kapanışların bir kez sayılması ve açık kalanın kapanmış kâr sayılmaması
- Açık pozisyon maliyet tabanı, doğrulanmış bid mark ile gerçekleşmemiş P/L ve spread'in
  ikinci kez düşülmemesi
- Sıfır örnek/payda durumlarında `UNKNOWN` ölçümler
- Eski/eksik mark ve eksik derinlikte `UNKNOWN`/`ABSTAIN`, uydurma mark/drawdown olmaması
- Gelecek verisi, eski kotasyon, dönem dışı olay, protokol uyumsuzluğu, holdout ve override
  reddi
- C7.1 manifest/hash'in yalnız bütünlük sayılması, sentetik fixture'ın ayrı etiketlenmesi,
  gerçek piyasa performansının `UNKNOWN` kalması ve çağıran iddialarının yok sayılması
- Donmuş C4/C5 referansı, C6 reddi, sabit güvenlik bayrakları, deterministik tekrar ve
  girdi sırası bağımsızlığı
