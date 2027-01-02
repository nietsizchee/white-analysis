# AKELMA AWS — izole, 7/24 araştırma çalışma altyapısı (pasif çalışma zamanı)

Bu belge `audit/akelma-aws-runtime` için hazırlanan izole araştırma
altyapısını anlatır. Mevcut A–E/D2/D3/E3 modülleri yeniden yazılmadı; ortak
veri sözleşmesi ve D5/C7.1 defter kimlikleri yeniden kullanıldı. Bu görevde
gerçek ağ çağrısı, AWS bağlantısı, kurulum, canlı D1, portföy, gerçek veya
Testnet emir ve Dark Analysis yoktur. Varsayılan kip `dry-run` ve ağsız
sentetik fixture'dır.

## Güvenlik bayrakları ve maliyet

- `canTrade=false`, `canPromote=false`, `liveLearning=false`
- `liveBackupStatus=BLOCKED`, `releaseStatus=BLOCKED`
- `realOrder=false`, `liveD1=false`, `darkAnalysis=false`
- `networkDefault=false`, `dryRunDefault=true`, `syntheticOnlyInThisTask=true`
- `paidServices=false`, `planUpgrade=false`, `extraCostUsd=0`
- Ek maliyet 0 USD'dir. Ücretli servis, plan yükseltme, AWS hesabına bağlanma
  veya gerçek veri saklama yoktur.

## Modüller ve adaptörler

| Dosya | Görev |
|---|---|
| `server/akelma-aws-market-adapter.mjs` | Dar izinli public market-data adaptörü. Yalnız `https://api.binance.com` üzerinde `/api/v3/time`, `/api/v3/klines`, `/api/v3/depth`, `/api/v3/ticker/24hr` uçlarına izin verir. Kimlik bilgisi başlığı/parametresi reddedilir. Varsayılan transport kapalıdır; ağ çağrısı yapılamaz. Hız, timeout ve backoff sınırları uygulanır. Ağsız fixture transport'u yalnız fixture'daki tam URL'leri sunar. |
| `server/akelma-aws-sqlite-store.mjs` | Kalıcı yerel SQLite (`node:sqlite`, WAL, `synchronous=FULL`, 0600 dosya). Ham metin/`raw_sha256` ve kanonik JSON/`canonical_sha256` ayrı; veri sözleşmesi bağlaması ayrı kapsamlarla doğrulanır. Atomik sayfa+checkpoint+defter yazımı, duplicate/replay, bozuk/eksik/ters sayfa, zaman gerilemesi, yanlış kaynak, zincir doğrulaması ve boyut/kayıt limitleri burada uygulanır. |
| `server/akelma-aws-ledgers.mjs` | D5/C7.1'deki 13 ayrı defter kimliğiyle izole, yalnız simülasyon defteri. Emir gönderme, borsa istemcisi veya gerçek portföy bağlantısı yoktur; kayıtlar `simulationOnly=true`, `executed=false`, `canTrade=false` taşır. Bir defterin kaydı diğerinde görünmez. |
| `server/akelma-aws-logger.mjs` | Günlük (`runtime-YYYY-MM-DD.log`) rotasyon, dosya/toplam boyut sınırı, hassas alan redaksiyonu. Limitte yazma durur; eski günlükler sessizce silinmez. |
| `server/akelma-aws-runtime.mjs` | Varsayılan dry-run, ağsız fixture doğrulama, izole fixture çalıştırma, zaman/kanıt kontrolü, kaynak bütçesi, güvenli durma ve sağlık raporu. |
| `server/akelma-aws-backup.mjs` | Özel (0700/0600), şifreli (`scrypt` + AES-256-GCM), AWS hesabından bağımsız yerel yedek, manifest/hash doğrulama ve yeni boş hedefe geri yükleme provası. |
| `scripts/akelma-aws-runtime.mjs` | Runtime CLI. Varsayılan dry-run; `--execute` yalnız yerel SQLite'a sentetik fixture yazar. Ağ/emir/D1/AWS bayrakları reddedilir. |
| `scripts/akelma-aws-backup.mjs` | Yedek CLI. Varsayılan plan; `--create`, `--verify`, `--restore`. Parola yalnız ortam değişkeni veya özel dosyadan okunur. |

## Veri sözleşmesi, zaman ve sayfa zinciri

- Ham veri baytlarının SHA-256'sı `aws_public_market_page_raw_bytes_utf8`
  kapsamındadır. Dönüştürülmüş/kanonik JSON SHA-256'sı
  `aws_public_market_page_canonical_json` kapsamındadır. İki özet ayrıdır ve
  birbirinin yerine kullanılmaz.
- Her sayfa `createDataContractBinding` ile sürüm, kanonikleştirme, hash
  algoritması, iki ayrı kapsam ve `synthetic=true` alanlarını taşır.
  `validateDataContractBinding` beklenen kapsam/özet/sentetik değerini doğrular.
- Zaman kanıtı `/api/v3/time` yanıtından doğrulanır: `serverTime` tam sayı,
  alınma zamanı sunucu zamanından önce olamaz, sapma `maxClockSkewMs`
  içindedir, gelecek zaman reddedilir ve zaman kanıtı hash'i saklanır.
- Sayfa aktarımında gözlem zamanı `observedAt` sunucu zamanından önce olamaz,
  gözlem gecikmesi ve taşıma gecikmesi sınırlıdır; `receivedAt >= observedAt`
  zorunludur.
- Checkpoint cursor, son sunucu/gözlem/alınma zamanı, son zincir hash'i, zaman
  kanıtı ve revizyon hash'li saklanır. Her sayfa önceki zincir hash'ine bağlı
  yeni `chain_hash` üretir. `verifyChain()` tüm sayfaları, sözleşmeleri,
  hash'leri, zinciri, checkpoint'i, 13 defter durumunu ve defter kayıt
  zincirlerini baştan doğrular.
- Eksik gerçek geçmiş doldurulmaz; sentetik fixture gerçek sayılmaz.
  `declaredReal=true`, `truth=REAL`, `sourceKind=real` veya `synthetic=false`
  içeren fixture `synthetic_as_real_rejected` ile reddedilir.
- Aynı sayfa anahtarı ve aynı içerik `REPLAY` olarak idempotent işlenir; farklı
  içerik `page_conflict` olur. Bozuk JSON `corrupt_page`, eksik sayfa
  `missing_page`, ters sıra `page_order_conflict`, yanlış kaynak/endpoint
  `source_mismatch`/`endpoint_not_allowed`, zaman gerilemesi `time_regression`
  olur. Güvenlik/veri bütünlüğü hatası güvenli durmayı tetikler ve sonraki
  çalıştırmalar `safe_stop_active` döner.
- SQLite yazımı tek `BEGIN IMMEDIATE` işlemindedir; sayfa, checkpoint ve 13
  defter gözlemi ya birlikte commit edilir ya da tümü geri alınır. Süreç
  çökse bile WAL'de commit edilmiş son işlem yeniden açılışta korunur.

## 13 ayrı sanal defter

Defter kimlikleri `analysis-d5-policies.mjs` içindeki `D5_LEDGER_IDS`
listesinden gelir (champion, 10 C3.1 hipotez, DCA, Grid = 13). Her sayfa için
her defter kendi ad alanında `page:<pageKey>` kaydı alır; kayıt yükü yalnız
simülasyon gözlemidir. Başlangıç sanal sermayesi 1000 USDT, emir başına maliyet
tavanı 50 USDT, en çok 20 pozisyon ve en az 1.000.000 USDT 24s hacim sabittir.
Emir gönderme fonksiyonu yoktur; `placeOrder`, `submitOrder`, `order`,
`apiKey`, `executed=true` gibi yükler reddedilir.

## Kaynak bütçesi ve güvenli durma

Hedef: `eu-north-1`, Amazon Linux 2023 ARM64, `t4g.small`, 2 vCPU / 2 GiB RAM,
20 GiB şifreli gp3, Node 24, Python 3.12, SQLite.

Düşük kaynak bütçesi (`AKELMA_AWS_RESOURCE_BUDGET`): RSS üst sınırı 384 MiB,
SQLite üst sınırı 1 GiB, en çok 100.000 sayfa/kayıt, sayfa başına 512 KiB,
günlük dosyası 5 MiB, toplam günlük 50 MiB, diskte en az 512 MiB boş alan ve
en çok %85 kullanım oranı, 24 istek/dakika, 5 sn timeout, 2 retry, 250 ms–2 sn
backoff. Değerler dosya/işlem bütçesini sınırlar.

RAM, disk, kayıt, sayfa veya günlük limitine ulaşıldığında runtime `SAFE_STOP`
ile durur; checkpoint ve mevcut deliller korunur, hiçbir kayıt/log silinmez.
Sağlık raporu `stopped`, `reason` ve `issues` alanlarını gösterir. Operatör
incelemesi olmadan durma nedeni temizlenmemelidir.

## Yedek planı ve geri yükleme provası

Gerçek veri saklanmadan önce `describeBackupPlan()` / `--plan` planı
uygulanmalıdır:

- Yedek dizini özel `0700`, dosyalar `0600` olmalıdır.
- Şifreleme standart kriptografi ile: `scrypt` (N=16384, r=8, p=1, 32 bayt
  anahtar) + AES-256-GCM (rastgele 16 bayt salt, 12 bayt IV, 16 bayt auth tag).
- Parola yedek dizininde veya manifestte saklanmaz; operatör tarafından ortam
  değişkeni ya da özel dosyadan verilir.
- Yedek hedefi AWS hesabından bağımsızdır; bulut sağlayıcısına yüklenmez.
- `manifest.json` ve `manifest.sha256`; şifreli metin SHA-256'sı, düz metin
  SHA-256'sı, boyutlar, KDF parametreleri ve kaynak SQLite bütünlük sonucu
  doğrulanır.
- Geri yükleme yalnız yeni ve boş bir yerel hedefe yapılır; kaynak/yedek
  üzerine yazılmaz. Kopya sonrası SHA-256 ve `PRAGMA integrity_check`
  doğrulanır. Yanlış parola veya bozuk şifreli metin `BLOCKED` döner ve hedefe
  dosya bırakmaz.
- Yedekleme veya geri yükleme delil/günlük/eski yedeği silmez.

Yerel prova (sentetik veriyle):

```bash
node scripts/akelma-aws-backup.mjs --plan
AKELMA_BACKUP_PASSPHRASE='en-az-12-karakter-ozel-parola' \
  node scripts/akelma-aws-backup.mjs --create --source /tmp/runtime.sqlite --target /tmp/akelma-yedek-1
AKELMA_BACKUP_PASSPHRASE='en-az-12-karakter-ozel-parola' \
  node scripts/akelma-aws-backup.mjs --verify --backup /tmp/akelma-yedek-1
AKELMA_BACKUP_PASSPHRASE='en-az-12-karakter-ozel-parola' \
  node scripts/akelma-aws-backup.mjs --restore --backup /tmp/akelma-yedek-1 --target /tmp/akelma-geri-yukleme-1
```

`liveBackupStatus=BLOCKED` ve `releaseStatus=BLOCKED` gerçek onaylı prova
tamamlanana kadar değişmez.

## Çalıştırma komutları

```bash
# Varsayılan: dry-run + ağsız sentetik fixture, hiçbir dosya yazılmaz
node scripts/akelma-aws-runtime.mjs
node scripts/akelma-aws-runtime.mjs --dry-run
node scripts/akelma-aws-runtime.mjs --backup-plan

# Yalnız yerel SQLite'a sentetik fixture yaz (ağ yok)
node scripts/akelma-aws-runtime.mjs --execute --offline-fixture \
  --store /tmp/akelma-runtime.sqlite \
  --fixture tests/fixtures/akelma-aws-public-pages-synthetic.json \
  --log-dir /tmp/akelma-runtime-logs

# Sağlık raporu
node scripts/akelma-aws-runtime.mjs --health --store /tmp/akelma-runtime.sqlite
```

Ağ, emir, Testnet, deploy, terfi, canlı öğrenme, D1, AWS, gizli anahtar veya
silme bayrakları CLI tarafından reddedilir (çıkış kodu 2).

## Pasif systemd şablonları ve kurulum/geri alma

- `deploy/akelma-aws/systemd/akelma-research.service`: pasif şablon; `[Install]`
  bölümü yoktur, `ConditionPathExists=/etc/akelma-research/APPROVED` ister,
  yalnız ağsız sentetik fixture'ı çalıştırır, `MemoryMax=512M`, `CPUQuota=50%`,
  `Restart=no`, `UMask=0077` içerir.
- `deploy/akelma-aws/systemd/akelma-research.timer`: pasif zamanlayıcı şablonu;
  servis onay dosyası olmadan çalışmaz.
- `deploy/akelma-aws/install.sh`: varsayılan dry-run. `--apply` yalnız kopyalar
  ve `daemon-reload` yapar; **servisi/timer'ı etkinleştirmez veya başlatmaz**.
- `deploy/akelma-aws/rollback.sh`: varsayılan dry-run. `--apply` timer/servisi
  durdurur/etkisizleştirir ve unit dosyalarını kaldırır; veri, günlük, yedek ve
  delilleri silmez.

Bu görevde bu betikler çalıştırılmadı; AWS'ye bağlanılmadı, kurulum/başlatma
yapılmadı.

## ARM64 doğrulama komutları (Amazon Linux 2023 üzerinde, yalnız onay sonrası)

```bash
uname -m                                  # beklenen: aarch64
cat /etc/os-release                       # Amazon Linux 2023
nproc                                     # beklenen: 2 (t4g.small)
free -m                                   # beklenen ~2048 MiB
lsblk -o NAME,SIZE,TYPE,FSTYPE,MOUNTPOINT # 20 GiB gp3, şifreli
node --version                            # beklenen: v24.x
python3.12 --version                      # beklenen: Python 3.12.x
node -e "require('node:sqlite'); console.log('sqlite-ok')"
node -e "const {DatabaseSync}=require('node:sqlite'); const d=new DatabaseSync(':memory:'); console.log(d.prepare('select sqlite_version() v').get())"
node --test tests/akelma-aws-runtime.test.cjs tests/akelma-aws-backup.test.cjs
python3.12 -m unittest discover -s tests -p 'test_*.py' -v
node scripts/akelma-aws-runtime.mjs --dry-run
systemctl is-enabled akelma-research.timer || true   # beklenen: disabled
systemctl is-active akelma-research.timer || true    # beklenen: inactive
stat -c '%a %n' /var/lib/akelma-research /var/log/akelma-research 2>/dev/null || true
```

## Ücretsiz plan kredisi ve son tarih kontrol listesi

Bu görevde hiçbir AWS hesabına bağlanılmadı ve ücret oluşturulmadı. Gerçek
kullanım öncesi operatör kontrol listesi (`docs/akelma-aws-operator-checklist.md`):

1. AWS hesabındaki ücretsiz plan/deneme kredisi bakiyesini ve **son kullanma
   tarihini** konsoldan doğrula; tarihi görev kaydına yaz.
2. Kredi bitiş tarihine kalan gün sayısını ve günlük maliyet tavanını not et.
3. Faturalandırma uyarısı/bütçesini sıfır ek maliyet hedefiyle kontrol et;
   ücretli destek, NAT Gateway, yönetilen yedek, ücretli log/izleme veya plan
   yükseltmesi açık olmamalıdır.
4. Kaynakları yalnız `eu-north-1`, `t4g.small`, 20 GiB gp3 ve yerel log/SQLite
   ile sınırla; ek ücretli servis açma.
5. Kredi bitmeden veya son tarihten önce çalışmayı durdur; `systemctl stop` /
   `rollback.sh` kullan ve veri/delil/yedekleri silmeden arşivle.
6. Kullanım sonrası fatura/credit sayfasını kontrol et; ek maliyet 0 USD
   dışında bir kalem varsa yeni harcamayı durdur ve raporla.
7. `liveBackupStatus=BLOCKED` ve `RELEASE=BLOCKED` gerçek onaylı yedek/geri
   yükleme provası ve maliyet kontrolü tamamlanana kadar korunur.

## Testler

- `tests/akelma-aws-runtime.test.cjs`: dry-run/ağsız fixture, adaptör
  izinleri/hız/timeout/backoff/kimlik reddi, SQLite atomikliği,
  duplicate/replay/çakışma, bozuk/eksik/ters sayfa, zaman gerilemesi, yanlış
  kaynak, sentetik-as-real reddi, servis çökmesi/yeniden başlama, disk/RAM/kayıt
  limiti ve güvenli durma, veri sızıntısı/redaksiyon, 13 izole defter, günlük
  rotasyon/limit, sağlık raporu, pasif systemd/CLI/ARM64 doküman kontrolleri.
- `tests/akelma-aws-backup.test.cjs`: yedek planı, özel izinler, AES-256-GCM +
  scrypt şifreleme, manifest/ciphertext hash, bozuk yedek reddi, yanlış parola,
  yeni boş hedefe geri yükleme, hash ve SQLite bütünlük doğrulaması, mevcut
  hedefe yazmama, kaynak/delil koruma.
