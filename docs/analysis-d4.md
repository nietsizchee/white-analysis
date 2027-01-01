# AKELMA D4: Sanal icra ve portföy riski

D4, C4'ün sanal giriş planını gerçek bir fill gibi ele almaz. `simulate(intent, bookAtArrival, lotState, rules, feeSpec)` yalnızca D2'nin yetkilendirilmiş ve ileriye dönük kanıtından üretilen, zayıf kimlikli `createVerifiedBookAtArrival` sonucunu kabul eder. Ham snapshot, imza, kaynak, istek, market/sembol/oturum ve sıra zinciri doğrulanmadan maliyet veya dolum tahmin edilmez. Arşiv, sentetik kayıt, OHLC veya caller tarafından sağlanan bir hash/`verified` alanı yürütme kanıtı değildir.

## Maliyet ve lot defteri

- C4.1 girdisi ve özeti yeniden doğrulanır; planlanan miktar, maksimum fiyat ve gerçekleşen sanal dolum ayrı kalır.
- Sanal alış, karar ve gecikme sonrasında edinilmiş en erken uygun ask derinliğini kullanır. Fiyat kademeleri tek bir niyet içindeki dilimler arasında tüketilir; her ayrı niyet kendi doğrulanmış kitabıyla başlar.
- Gerçek ask/bid seviyeleri spread ve piyasa etkisini zaten içerir; bunlara ikinci kez kayma eklenmez. Komisyon, doğrulanmış base veya quote varlığına yazılır. Alışın brüt bedeli ve komisyon eşdeğeri birlikte 50 USDT sınırını aşamaz; miktar lot adımına aşağı yuvarlanır. MinNotional, tick, lot, sembol durumu ve en az 1 milyon USDT 24 saatlik hacim yeni alış için uygulanır. Düşük hacim mevcut lotların izlenmesini veya uygun derinlikte sanal satılmasını durdurmaz.
- Görünen miktar tükenir; yetersiz derinlikte yalnız gerçekleşebilen kısım kaydedilir ve kalan iptal edilir. Base-komisyonu nedeniyle satılamayan en küçük lot artığı silinmez.
- Lot durumu nakit, ayrılmış maliyet tabanı, miktar, giriş ücreti ve gerçekleşmiş P/L'yi ayrı saklar. Her uygulama nakit + maliyet tabanı = başlangıç sermayesi + gerçekleşmiş P/L değişmezini denetler. Mark, gerçekleşmemiş P/L ve net satılabilir değer ayrı raporlanır; eksik veya bayat kanıtta sıfır yerine `UNKNOWN` kullanılır.

## Risk ve çıkış

`reconcileD4Risk` doğrulanmış kitaplardan orta fiyat markı ve derinliğe göre net satılabilir değeri üretir. C5.2 ve C5.3 raporları mevcut doğrulama işlevleriyle yeniden hesaplanır; C5 portföyü D4 nakit/lotlarıyla ve stres raporunun C5.2 hash bağıyla tam uyuşmazsa birleşik sonuç `UNKNOWN` kalır. C5 girdisi yoksa başarı şekilli varsayılan kullanılmaz.

`simulateD4ExitSequence`, yalnız doğrulanmış ve zaman/sıra bütünlüğü olan kitaplar üzerinden stop boşluğu, hedef, kısmi çıkış, trailing eşik ve zaman aşımını değerlendirir. OHLC mumundaki stop/hedef sırası bilinmediğinden mum verisi fill üretemez. Çıkış fiyatı mevcut bid derinliğinden gelir; yeterli bid yoksa sanal defter tamamlandı diye işaretlenmez. Yeni alış için volume eşiği ile açık lotların izlenmesi ayrıdır.

## Sabit güvenlik sınırları

Başlangıç sanal sermayesi 1000 USDT, tek alış niyeti maliyet tavanı ücret dahil 50 USDT, açık pozisyon üst sınırı 20'dir. `canTrade=false`, `canPromote=false`, `realC7Status=UNKNOWN`; D4 emir göndermez, ağ kullanmaz, Testnet'e bağlanmaz ve canlı portföyü değiştirmez. D4 sonuçları yalnız çevrimdışı araştırma/sanal muhasebedir; gerçek fill, performans veya terfi kanıtı değildir.
