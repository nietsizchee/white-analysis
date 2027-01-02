# AKELMA D1 — güvenli yedekleme ve geri yükleme prototipi

Bu prototip, özel White Analysis v36 sitesindeki canlı D1 veritabanının
güvenli yedeği ve izole geri yüklemesi için bağımsız, yerel ve test edilebilir
bir sözleşme sunar. Yalnız sentetik test verileriyle çalışır; özel v36 kaynağı,
canlı D1 verisi, Testnet sırrı, anahtar veya gerçek portföy kaydı bu depoya
girmez. Gerçek sağlayıcı dışa aktarımı alınmadığı için canlı yedek doğrulaması
ve yayın durumu **BLOCKED** kalır. Sentetik testlerdeki `OK`, yerel sentetik
artefaktın bütünlük sonucudur; gerçek canlı D1 yedeği değildir.

Güvenlik bayrakları tüm sonuçlarda sabittir: `readOnly=true`,
`liveD1Access=false`, `providerExportCalled=false`,
`liveWorkerEndpointAdded=false`, `workerNodeSqliteDependency=false`,
`canTrade=false`, `canPromote=false`, `liveLearning=false`,
`automaticDecision=false`, `realOrder=false`, `darkAnalysis=false`, ek bütçe
`0` USDT. Canlı Worker'a endpoint eklenmez ve Worker tarafına Node/SQLite
bağımlılığı getirilmez.

## Dosyalar ve sınırlar

- `server/analysis-d1-backup-contract.mjs`: saf, senkron, Node/SQLite/fs/ağ
  bağımlılığı olmayan sözleşme; manifest, anlık görüntü doğrulaması, batch
  planı, izinli SELECT kataloğu ve yerel mutabakat.
- `scripts/analysis-d1-backup-verify.mjs`: yerel dosya doğrulama, izole SQLite
  geri yükleme ve yalnız sentetik kaynak için yerel SQLite dışa aktarım
  yardımcısı. Ağ veya sağlayıcı çağrısı yapmaz.
- `tests/analysis-d1-backup.test.cjs`: sentetik regresyon testleri.
- `docs/analysis-d1-backup.md`: bu belge.

Gerçek yedek yalnız yetkili sağlayıcı ortamında şifreli ve özel olarak
saklanır; manifest veya anlık görüntü dosyası açık depoya, loga veya rapora
yazılmaz. Bu prototipteki raporlar ham satırları, portföy kimliklerini veya
not alanlarını döndürmez; portföy kimlikleri özetlenir.

## Sürümlü manifest (`analysis-d1-backup-manifest-v1`)

`buildBackupManifest({ snapshot, artifactFileName })` tam anlık görüntü
dosyasından sürümlü manifest üretir. Manifest şunları taşır:

- kaynak ve veritabanı kimliği (`provenance.sourceId`,
  `provenance.databaseId`);
- anlık görüntü zamanı (`snapshotAt`) ve sağlayıcı bookmark kanıtı
  (`providerBookmark`);
- tam dosya SHA-256 ve bayt boyutu (`artifact.sha256`, `artifact.bytes`);
- şema özeti, tablo/kolon tanımları, indeksler ve kısıtlar
  (primary key, unique, foreign key, check, not null) ile `schemaSha256`;
- her tablo için satır sayısı ve satır SHA-256 özeti (`tables[]`);
- sayfa kanıtı: sayfa sayısı, sıra numarası, tablo, satır sayısı ve digest
  (`capture`), `complete=true`;
- revizyon (`revision` / `provenance.revision`) ve manifest özeti
  (`manifestDigest`).

Anlık görüntü biçimi `analysis-d1-backup-snapshot-v1` olup hücreleri açık
tiplerle taşır: `null`, `integer` (int64 sınırında ondalık metin; büyük
tamsayılar kaybolmaz), `real`, `text`, `blob` (base64). Eksik tablo, eksik
sayfa, kırpılmış hücre (`truncated`), yanlış tip, yinelenen primary key/unique
değeri, satır sayısı veya digest uyuşmazlığı tam yedek olarak kabul edilmez.
Referans sentetik şema sekiz tabloyu kapsar: `portfolios`,
`portfolio_cash`, `trades`, `fills`, `lots`, `accounting_entries`,
`revisions`, `archives`. Bu şema özel v36 üretim şeması değildir; gerçek
sağlayıcı anlık görüntüsü doğrulanırken yetkili ortamdan gelen beklenen şema
SHA-256 değeri kullanılmalıdır (`expectedSchemaSha256`).

## D1 batch işlemi: teorik uygunluk

`assessD1BatchExportPlan()` yalnız sabit izinli `SELECT` sorgularından oluşan
kataloğu kabul eder (`D1_BACKUP_ALLOWED_SELECT_SQL`). Sorgular mutasyon,
`PRAGMA`, `ATTACH/DETACH`, çoklu ifade, `LIMIT/OFFSET` veya sayfalama içeremez.
`db.batch()` sonuçlarının tek transaction kapsamında tek tutarlı anlık
görüntü verdiği kanıtlanmadan ve tüm veri tek seferde alınmadan yedek üretilmez;
çok sayfalı tutarsız kayıtlar birleştirilerek sahte anlık görüntü oluşturulmaz.

Planın `OK` olması için çağıran tarafından kanıtlanması gereken koşullar:

- sağlayıcı batch garantisi: `batchGuarantee.singleTransaction=true`,
  dokümantasyon referansı;
- anlık görüntü tutarlılığı: `snapshotConsistency.proven=true`, bookmark ve
  snapshot zamanı;
- boyut/limit kanıtı: `limits.proven=true`, `allWithinLimits=true`, statement,
  satır ve bayt üst sınırları içinde kalma;
- tam kapsam: tüm katalog tabloları, `complete=true`, `noPagination=true`,
  `truncated=false`;
- gerçek sağlayıcı dışa aktarımı (`actualExport=true` ve artefakt SHA-256).

Bu koşullardan biri eksikse veya sağlayıcı dışa aktarımı yoksa sonuç
`BLOCKED` olur. Prototip canlı D1'e bağlanmaz, sağlayıcı export'u çağırmaz ve
`liveProviderExportVerified` daima `false`, `liveBackupStatus` daima
`BLOCKED` kalır.

## İzole geri yükleme

`restoreD1Backup()` varsayılan olarak dry-run çalışır; hiçbir dosya yazmaz.
Yazma yalnız açık `dryRun:false` / CLI `--execute` ile ve yeni bir hedef
dosyaya yapılır. Hedef zaten varsa, kaynak manifest/anlık görüntüyle aynıysa
veya hedef dosya adı güvenli değilse işlem reddedilir; orijinal dosya ve
mevcut veritabanı hiçbir koşulda üzerine yazılmaz.

Geri yükleme öncesinde manifest özeti, dosya boyutu/SHA-256, kapsam, kaynak,
revizyon, şema ve mutabakat doğrulanır. Şema SQL'i yalnız güvenli
`CREATE TABLE` / `CREATE [UNIQUE] INDEX` ifadeleri olabilir; yorum, çoklu
ifade, `DROP`, `ATTACH`, `PRAGMA`, yazma veya benzeri güvensiz SQL reddedilir.
Geri yükleme geçici ve özel bir dizinde yeni SQLite dosyasına yapılır; ardından
şu kontroller çalıştırılır:

- `PRAGMA integrity_check` sonucu `ok`;
- `PRAGMA foreign_key_check` boş;
- tablo/kolon/primary key/foreign key/unique/check ve indekslerin şema ile
  karşılaştırılması;
- her hücrenin SQLite tipi (`typeof`), büyük tamsayı değeri, metin/real/null
  değeri ve satır sayısı/row hash eşleşmesi;
- hedef dosya SHA-256 ve bayt boyutu.

Geçici veritabanı doğrulanmadan hedefe kopyalanmaz. Hedefe kopyalama
`COPYFILE_EXCL` ile yarış koşulunda da mevcut dosyanın üzerine yazmaz. Herhangi
bir hata olursa geçici dizin ve kısmi hedef temizlenir, `restored=false` ve
`written=false` döner. İki bağımsız geri yükleme aynı manifest, veri ve satır
özetlerini üretir.

## Yerel mutabakat

`reconcileD1Snapshot()` portföyleri birleştirmeden ayrı ayrı doğrular:

- ayrı portföy kimlikleri ve ayrı kimlik anahtarları; aynı kimlikler çakışma
  olarak `BLOCKED`;
- başlangıç nakdi, serbest/rezerve nakit ve işlemlerden türetilen nakit;
- alım/satım kayıtları ve kısmi icralar (`fills`); eksik icra, sıra boşluğu
  veya işlem miktarı uyuşmazlığı;
- FIFO lotları, kısmi kapanışta kalan miktar/maliyet ve lot uyuşmazlıkları;
- komisyonlar (USDT dışı değerlenmemiş varlık varsa tahmin edilmez,
  `BLOCKED`);
- her satış için gerçekleşmiş brüt, komisyon ve net sonuç ile
  `accounting_entries` kaydı; eksik muhasebe kaydı veya fark `BLOCKED`;
- revizyon geçmişi: yinelenen/boş/aralık dışı revizyon, tablo satırı
  revizyonunun kaydı olmaması ve manifest revizyon uyuşmazlığı;
- arşiv kayıtları: arşiv bayrağı, arşiv revizyonu, zaman damgası ve SHA-256
  özeti; arşivlenmiş portföy için eksik arşiv kaydı.

Eksik geçmiş tahmin edilmez; etkilenen portföyün `realizedNetUsdt` değeri
`null` olur ve durum `BLOCKED` döner. Raporlarda yalnız özetlenmiş portföy
referansları ve mutabakat sonuçları bulunur; ham satırlar, notlar, sırlar,
anahtarlar veya Testnet bilgileri yazılmaz.

## Komut satırı

```text
node scripts/analysis-d1-backup-verify.mjs
node scripts/analysis-d1-backup-verify.mjs --verify \
  --manifest <manifest.json> --snapshot <snapshot.json> \
  [--expected-source <id> --expected-database <id> \
   --expected-revision <n> --expected-schema-sha256 <sha256>]
node scripts/analysis-d1-backup-verify.mjs --restore \
  --manifest <manifest.json> --snapshot <snapshot.json> \
  --target <yeni.sqlite> [--execute] \
  [--expected-source <id> --expected-database <id> \
   --expected-revision <n> --expected-schema-sha256 <sha256>]
```

Argümansız çağrı dry-run özeti yazar ve hiçbir dosya oluşturmaz.
`--execute` olmadan geri yükleme yazmaz. `--live`, `--network`, `--provider`,
`--export-live`, `--trade`, `--order`, `--promote`, `--deploy`, `--dark`,
`--cron`, `--notify`, `--enable`, `--fetch`, `--testnet` gibi bayraklar
reddedilir ve çıkış kodu `2` olur. Yerel doğrulama/geri yükleme başarısı `0`,
`BLOCKED` sonuç `1` döner; canlı durum yine `BLOCKED` olarak raporlanır.

## Test ve doğrulama

`tests/analysis-d1-backup.test.cjs` şunları kapsar:

- saf sözleşmenin Node/SQLite importu içermemesi ve güvenlik bayrakları;
- batch planının tek transaction, tutarlılık, limit, tam kapsam ve gerçek
  export kanıtı olmadan `BLOCKED` kalması, sayfalama birleştirmenin reddi;
- manifest alanları, sabit SELECT kataloğuyla sentetik SQLite dışa aktarımı,
  büyük tamsayı (`9007199254740993`) ve veri tiplerinin korunması;
- ayrı portföy mutabakatı (nakit, alım/satım, lot, kısmi icra, komisyon,
  net sonuç, revizyon, arşiv) ve rapor gizliliği;
- varsayılan dry-run, izole geri yükleme, onaylı `--execute`, veri tipi/büyük
  tamsayı/`integrity_check`/`foreign_key_check`/şema doğrulaması;
- iki bağımsız geri yükleme eşitliği ve orijinallerin değişmemesi;
- eksik sayfa, kesilmiş değer/dosya, farklı snapshot, çift kayıt, bozuk
  checksum, yanlış şema/revizyon, güvensiz SQL, yanlış kaynak/scope;
- eksik muhasebe kaydı ve eksik geçmişte tahmin yapılmaması;
- eksik/bozuk dosya, mevcut hedefin üzerine yazma girişimi, kısmi geri
  yükleme temizliği ve CLI davranışı.

Testler sentetiktir; gerçek canlı D1 yedeği değildir ve canlı yayın kararını
değiştirmez. Mevcut testler korunur; yeni testler `npm test` kapsamında
çalışır ve Python testleri ayrıca çalıştırılır.
