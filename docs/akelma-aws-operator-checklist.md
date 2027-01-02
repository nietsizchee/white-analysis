# AKELMA AWS operatör kontrol listesi

Bu liste yalnız operatör içindir. Bu görevde hiçbir AWS hesabına bağlanılmadı,
kurulum/başlatma yapılmadı ve ücret oluşturulmadı. Tüm kutular gerçek onay
sonrası işaretlenir. `canTrade=false`, `canPromote=false`,
`liveLearning=false`, `liveBackupStatus=BLOCKED`, `releaseStatus=BLOCKED`.

## 1. Onay ve kapsam

- [ ] Yeni çalışma için açık operatör onayı alındı.
- [ ] Kapsam yalnız küçük ölçekli public piyasa verisi + zaman/kanıt + yerel
      SQLite; emir/Testnet/D1/Dark Analysis yok.
- [ ] Ek maliyet hedefi 0 USD; ücretli servis ve plan yükseltmesi yok.
- [ ] `eu-north-1`, Amazon Linux 2023 ARM64, `t4g.small`, 2 vCPU/2 GiB RAM,
      20 GiB şifreli gp3, Node 24, Python 3.12, SQLite hedefi doğrulandı.

## 2. Ücretsiz plan kredisi ve son tarih

- [ ] Kalan ücretsiz plan kredisi konsoldan kontrol edildi ve not edildi.
- [ ] Kredinin son kullanma tarihi kontrol edildi; tarih ve kalan gün not edildi.
- [ ] Bütçe/fatura uyarısı ve günlük maliyet tavanı kontrol edildi.
- [ ] NAT Gateway, yönetilen yedek, ücretli log/izleme, ücretli destek ve plan
      yükseltmesi kapalı.
- [ ] Kredi bitmeden/son tarihten önce durdurma planı yazıldı.
- [ ] Kullanım sonrası fatura/credit sayfası kontrol edildi; ek maliyet 0 USD.

## 3. ARM64 ve çalışma zamanı doğrulaması

- [ ] `uname -m` çıktısı `aarch64`.
- [ ] `/etc/os-release` Amazon Linux 2023 gösteriyor.
- [ ] `nproc` = 2, `free -m` ~2048 MiB, disk 20 GiB şifreli gp3.
- [ ] `node --version` v24.x; `python3.12 --version` 3.12.x.
- [ ] `node -e "require('node:sqlite')"` başarılı; SQLite sürümü okundu.
- [ ] `node scripts/akelma-aws-runtime.mjs --dry-run` `OK`, `networkUsed=false`.
- [ ] `node scripts/akelma-aws-runtime.mjs --backup-plan` `0 USD` ve
      `independentOfAwsAccount=true` gösteriyor.
- [ ] Testler: `node --test tests/akelma-aws-runtime.test.cjs
      tests/akelma-aws-backup.test.cjs` ve Python unittest geçti.

## 4. Pasif systemd ve güvenli durma

- [ ] `deploy/akelma-aws/install.sh` önce `--dry-run` ile incelendi.
- [ ] `--apply` servis/timer'ı başlatmaz/etkinleştirmez; `systemctl
      is-enabled akelma-research.timer` `disabled`, `is-active` `inactive`.
- [ ] Onay dosyası `/etc/akelma-research/APPROVED` bilinçli oluşturulmadı.
- [ ] Veri dizini ve günlük dizini `0700`, dosyalar `0600`.
- [ ] `MemoryMax=512M`, `CPUQuota=50%`, `UMask=0077`, `Restart=no` görüldü.
- [ ] Güvenli durma sonrası checkpoint, delil, günlük ve yedeklerin silinmediği
      doğrulandı.
- [ ] Geri alma `deploy/akelma-aws/rollback.sh` (önce dry-run, sonra `--apply`)
      ile yapıldı; veri/günlük/yedek korundu.

## 5. Gerçek veri öncesi zorunlu yedek ve geri yükleme provası

- [ ] Yedek hedefi AWS hesabından bağımsız, özel yerel dizin.
- [ ] Parola operatör tarafından yalnız ortam değişkeni/özel dosyadan verildi;
      yedekte/manifestte/repoda yok.
- [ ] `scrypt` + AES-256-GCM ile şifreli yedek oluşturuldu.
- [ ] `manifest.sha256`, ciphertext SHA-256 ve `0700/0600` izinleri doğrulandı.
- [ ] Yeni boş yerel hedefe geri yükleme provası `OK`; düz metin SHA-256 ve
      `PRAGMA integrity_check` doğrulandı; kaynak/yedek değişmedi.
- [ ] Yanlış parola/bozuk yedek denemesi `BLOCKED` verdi ve hedefe dosya
      bırakmadı.
- [ ] Sonuç operatör kaydına yazıldı. Bu tamamlanana kadar
      `liveBackupStatus=BLOCKED` ve `releaseStatus=BLOCKED`.

## 6. Sınırlar ve yasaklar

- [ ] Gerçek D1, portföy, mevcut site, `main`, merge, force push, deploy yok.
- [ ] Özel v36 dosyaları, API anahtarları, gerçek/Testnet emir yok.
- [ ] Dark Analysis yok; gerçek ağ çağrısı bu görev kapsamında yapılmadı.
- [ ] Ücretli servis, AWS hesabına bağlanma ve plan yükseltmesi yok.
