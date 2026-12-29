# B5.4 gerçek Worker/D1 bağlantısı ve yayın kılavuzu

Bu kılavuz yalnız planlama içindir. Bu görevde production'a bağlanılmadı, D1 migration uygulanmadı, Worker deploy edilmedi ve canlı site değiştirilmedi. Tüm adımlar geri alınabilir olacak şekilde ayrı bir ortamda yapılmalıdır.

## Ön koşullar

- Ayrı bir Worker ortamı veya ayrı bir Worker adı kullanın. Canlı Worker'a doğrudan bağlanmayın.
- Ayrı bir D1 binding kullanın: `ANALYSIS_DB`. Bu binding yalnız `SELECT` yapan B5.2 route'una verilir.
- Ayrı bir checkpoint storage binding kullanın: `ANALYSIS_SHADOW_STORE`. Bu store B5.3 lease/CAS kayıtlarını tutar ve export DB'sinden ayrıdır.
- Owner kimliği ve doğrulaması zorunludur. `ownerAuth` yalnız `{ verified: true, owner: true, userId }` döndürmelidir.
- Tek aktif scope sabitlenmelidir: `experimentId`, `collectionPeriod`. İstekten gelen farklı scope reddedilir.
- `ANALYSIS_B5_MODE=off` varsayılan olmalıdır. Yalnız test ortamında `analysis_export` ve `shadow_observe` ayrı ayrı açılır.

## Aşamalı ve geri alınabilir bağlantı

1. **Hazırlık (yazma yok):** Ayrı D1 kopyasında B5.2 route'unu çalıştırın. `limit=1` ve `limit=500` ile iki istek atın. Yanıt `Cache-Control: no-store`, `SELECT_ONLY`, `readOnly=true`, `canTrade=false`, `canChangePolicy=false` olmalıdır. DB statiklerinde yazma sayısı sıfır kalmalıdır.
2. **Salt okunur export:** Route'u yalnız owner'a açın. Feature flag `analysis_export=on`, `shadow_observe=off` olsun. Tüm sayfaları cursor zinciriyle toplayın. Son sayfa `done=true` olmalıdır.
3. **Kuru doğrulama:** `verifyB5ExportChain` ile raw byte, hash, manifest, cursor, scope ve watermark zincirini doğrulayın. `status="OK"` değilse durun; checkpoint yazmayın.
4. **Gölge gözlem:** Feature flag `shadow_observe=on` yapın. Ayrı `ANALYSIS_SHADOW_STORE` üzerinde B5.3 döngüsünü tek `runId` ile çalıştırın. `canTrade=false` ve `canChangePolicy=false` yanıtını kontrol edin.
5. **Durum kontrolü:** `buildShadowLoopStatusReport` çalıştırın. `dataQuality`, `maturation` ve `modelSuitability` alanlarını okuyun. `modelSuitability.automaticApply=false` olmalıdır.
6. **Tekrar ve kesinti:** Aynı `runId` ile ikinci kez çalıştırın; checkpoint değişmemeli ve `idempotent=true` dönmelidir. Lease sahibi çökerse TTL sonrası devralma test edilmelidir.
7. **Geri alma:** `shadow_observe=off` yapın, zamanlayıcıyı durdurun ve `analysis_export=off` yapın. Yeni checkpoint yazılmaz. Gerekirse ayrı `ANALYSIS_SHADOW_STORE` kaydını silin; export DB'sine dokunmayın.

## Zorunlu güvenlik kapıları

- Export DB bağlantısı yalnız okuma yapar. `INSERT`, `UPDATE`, `DELETE`, `PRAGMA` ve transaction yazımı yoktur.
- `pageAcquiredAt`, `requestStartedAt` ve `exportStartedAt` ayrı okunur. Clock geriye giderse istek `BLOCKED` olur ve cutoff ilerlemez.
- Sayfa zinciri tamamlanmadan veya hash/manifest doğrulanmadan checkpoint yazılmaz.
- Eksik veri `ABSTAIN`, bozuk kanıt `BLOCKED` olur; son geçerli checkpoint korunur.
- Tahmin yalnız gerçek kayıt zamanı ve doğrulanmış veri ile, sonuçtan önce yazılır.
- Model kanıtı yetersizse `ABSTAIN` olur. Holdout kilitli kalır.
- `canTrade=false`, `canChangePolicy=false`, `realOrder=false`, `modelSelection=false`, `threshold=null` her yanıtta korunur.

## Geri alma kontrol listesi

- [ ] Feature flag'ler kapalı.
- [ ] Zamanlayıcı durduruldu.
- [ ] Ayrı checkpoint store salt okunur doğrulandı.
- [ ] Export DB yazma sayacı sıfır.
- [ ] Son checkpoint hash'i kaydedildi.
- [ ] Canlı site, portföy, Testnet/Futures ve gerçek emir kapsam dışında.

## Açık kalan production şartları

- Gerçek owner auth ve oturum doğrulaması.
- Ayrı D1 binding ve salt okunur rol.
- Ayrı checkpoint storage ve lease/CAS uygulaması.
- Cron/Worker zamanlayıcı bağlantısı ve gözlemlenebilirlik.
- Deployment sonrası geri alma provası.
- Yasal/operasyonel onay ve yatırım tavsiyesi olmadığının açıkça belirtilmesi.

Bu şartlar tamamlanmadan production bağlantısı yapılmamalıdır.
