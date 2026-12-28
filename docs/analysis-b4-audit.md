# B4.1 offline veri ve kimlik denetimi

`server/analysis-b4-audit.mjs`, `auditSnapshot(merged, manifest)` adında saf, offline bir fonksiyon yayımlar. Ağ, D1, Worker, portföy, emir, eğitim, etiket, tahmin, eşik optimizasyonu veya portföy simülasyonu yapmaz. Girdi değiştirilmez; `canTrade` ve `canChangePolicy` her durumda `false`dır.

## Girdi biçimleri

Fonksiyon aşağıdaki biçimleri kabul eder:

- B2 `mergeAnalysisB2ExportPages` çıktısı olan doğrudan merged JSON ve ayrı manifest.
- `{ merged, manifest, rawPages?, featureEvents?, rawBytes? }` paketi.

Raw pages sağlanmışsa B2 merger bağımsız çalıştırılır; cursor zinciri, scope, watermark, sayfa sıralaması ve duplicate kuralları merger tarafından doğrulanır. Merged/raw satır veya metadata çatışması `BLOCKED` olur. Yalnız merged JSON varsa sayfa zinciri doğrulanmış sayılmaz ve `raw_pages_not_supplied` ile `ABSTAIN` döner.

## Kesim zamanı ve export

- `startedAt = now = cutoff` UTC milisaniye olarak doğrulanır. Watermark kesim zamanı değildir; watermark cutoff’tan sonra olamaz.
- `export.complete === true`, B2 versiyonu, experiment/collection period scope, consistency ve kaynak versiyonları denetlenir.
- B2 `exactSnapshot = false` korunur. Cross-table transaction veya kesin snapshot iddiası kabul edilmez.
- Eksik/kısmi export, yanlış scope, cursor/watermark veya identity çatışması `BLOCKED`; geçerli veri fakat eksik kanıt `ABSTAIN` olur. `OK` yalnızca gerekli kanıtların tamamlandığı durumdur.
- `issues` kod dizisidir; `issueDetails` kod, severity, message, count ve sınırlı ID listesi taşır.

## Manifest ve canonical kimlik

Manifestte schemaVersion, sourceVersions, experiment/period, motor/engine branch, risk/profile/policy provenance, UTC cutoff, scan watermark, counts ve parentId beklenir. Bilinmeyen metadata `unknown` olarak ayrılır, uydurulmaz.

`snapshotId` / `canonicalContentSha256`, canonical payload’ın SHA-256 değeridir. Object key sıralaması ve analiz tablolarının satır sıralaması kimliği değiştirmez; exact duplicate tek satır sayılır. İçerik, cutoff, scope, target-rule, provenance veya feature içeriği değişirse yeni ID üretir. Eski girdi nesnesi değiştirilmez.

`rawHash` yalnız açıkça supplied ham bayt (`Uint8Array`, byte dizisi veya encoding’li string) varsa hesaplanır. JSON’un stringleştirilmesiyle raw hash uydurulmaz. Ham bayt hash’i yalnız canonical dataset/manifest ile doğrulanmış bir `rawContentBinding` (veya eşdeğer raw dataset binding) varsa `rawHashVerified=true` yapar; bağlantı kanıtsızsa hash hesaplansa bile kaynak doğrulaması iddia edilmez ve `ABSTAIN` üretilir. Manifest raw hash’i ile bayt hash’i çelişirse `BLOCKED` olur; baysız manifest raw hash’i yalnız `ABSTAIN` sebebidir.

## K/C kimliği ve uzlaştırma

- `K = (experimentId, scanTime, symbol)`; overall tekil gözlemdir.
- `C = (K, strategy)`; her strateji ayrı gözlemdir.
- Exact duplicate tek sayılır; conflicting duplicate karantinaya alınır ve `excludedIds` içine yazılır.
- Orphan candidate/follow-up, yanlış hedef, scope, decision-time ve observation-time uyumsuzlukları raporlanır.
- B1 ve B3 raporları aynı cutoff ve target-rule ile yeniden hesaplanır; raw/unique/result/overall sayıları ve gross ölçümleri uzlaştırılır. Overall/strategy gross çatışması `BLOCKED` olur.
- Experiment, collection period, motor kolu ve source version sayımları ayrı dimension’larda tutulur.

## Profil, skor ve özet

`1000/50/20` aktif profili yalnız açık active + verified provenance ile yetinmez; capital/risk/capacity alanlarında veya üçlü sayısal dizide gerçek `1000/50/20` eşliği ve doğrulanmış sayısal kanıt da gerekir. Kimlik veya verified bayrağı tek başına yeterli değildir. Legacy ve unknown profiller ayrıdır. Quant ve multi-strategy score kökeni kanıtlanmadan birleştirilmez; çatışmalı köken `BLOCKED`, kanıtsız köken `ABSTAIN` ve `combinedScore = null` olur.

Aday özeti varsayılan olarak 20 satırdır. Bu kesim pozisyon limiti değildir; `positionLimit` ve eksik evren kapsamı `unknown` kalır. Follow-up satırlarından eksik aday evreni uydurulmaz.

## Feature ve veto denetimi

Dış/bundle feature event’inin decisionTime’ı event metninden değil, active candidate Map’indeki adayın scan ile eşleşen ve doğrulanmış gerçek decisionTime’ından alınır; scan kanıtı eksikse event öğrenilebilir olmaz. CandidateId eksik/çelişkili veya event’in karar zamanı adayla uyuşmuyorsa event öğrenilebilir olmaz. `eventAt <= availableAt < decisionTime` temel kuraldır; `availableAt = decisionTime` yalnız karar sırasıyla karşılaştırılabilir doğrulanmış immutable sequence ile event’in decision sınırından önce olduğu kanıtlanınca kabul edilir. `eventAt = availableAt < decisionTime` tek başına sıra eksikliği hatası değildir. Future, açık/kapalılık kanıtı olmayan mum türevi, orphan candidate, decision-time uyumsuzluğu, kanıtsız, sırasız veya eşzamanlı kanıtsız olaylar `features.excludedIds` içine alınır. Feature value/unit/version/origin ve provenance kanıtı da zorunludur. Bu reddler B1 gross ölçümünü silmez; `reconciliation.gross` korunan gross sayımını ve örneğini taşır.

İlk veto `marketRisk` ise ve sonraki filtreler, kapasite veya ranking için açık kanıt yoksa `wouldBuy = "unknown"` olur. `wouldBuy=true` yalnız doğrulanmış sıralı risk/filtre, nakit, açık risk, kapasite, ranking ve icra kanıtlarının tamamıyla verilebilir; tek `subsequentFiltersPassed`, kapasite veya rank kanıtı yeterli değildir. Kapasite, ranking veya 20 satırlık özet başka bir limiti kanıtlamaz.

## Ölçüm kapsamı ve sınırlamalar

`coverage.measurements`, B1/B3 horizon kategori sayılarını; `dueCoverage` due valid/total ve oranı ayrı taşır. `missing_immature`, due `missing`, pending, invalid ve conflict karıştırılmaz. B2’nin mutable follow-up ve late-arriving-row uyarıları korunur; kesin cross-table snapshot veya tam evren garantisi verilmez.

Bu modül yalnız offline veri ve kimlik denetimidir. Model eğitmez, etiket hesaplamaz, tahmin yapmaz, optimum eşik önermez ve portföy simülasyonu yapmaz.
