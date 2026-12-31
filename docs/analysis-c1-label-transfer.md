# A00 B4 pooled label → C1.2a panel doğrulanmış kanıt köprüsü

`server/analysis-c1-label-transfer.mjs` çevrimdışı bir köprüdür. `transferB4LabelsToC1(options)` ve `buildC1InformationPanelFromB4(options)` dışa aktarılır. Ağ, D1 yazımı, portföy, Testnet, gerçek emir, model terfisi ve politika değişikliği yoktur.

## Güven modeli

- `opts.chain`, `opts.access`/`opts.labelAccess` veya `scope.scoreDefinitionId` tek başına kanıt sayılmaz.
- Ham paged export zinciri (`rawPages`, `rawBytes`, `pageEvidence`) trusted-reader akışıyla yeniden doğrulanır; raw pages ile raw bytes uyuşmazsa `BLOCKED` olur.
- B4 audit ham export baytları ve sayfaları üzerinden yeniden hesaplanır. Gerçek `snapshotId` yeniden hesaplanan auditten gelir; dışarıdan verilen audit/chain snapshot'ı ile karşılaştırılır.
- B4 B1/B3 raporları ve B4 pooled 4h etiketleri aynı audit, merged export, feature event ve erişim kanıtı üzerinden yeniden hesaplanır. Dışarıdan verilen B4 label raporu yalnız tutarlılık kontrolünden geçer; çelişen G, hedef zamanı, karar zamanı veya K `BLOCKED` üretir.
- Her label için raw export'taki candidate K, `decisionTime`, `entry_price`, followup hedefi/`close_price`/`observed_at`/`status` ve 5 dakika ızgarasındaki `targetTime`/`endAt` dönüşü doğrulanır (örnek: 10:02 karar → 14:02 hedef → 14:05 kapanış).
- `availableAt` yalnız kapsamlı erişim provenance nesnesi (`source`, `candidateId`, `horizonHours`, `recordedAt`, verified alanları) ile raw candidate id'ye bağlanır; caller'ın yalnız `verified=true`/`provenanceVerified=true` bayrakları geçmez. Erişim kapanıştan önceyse `ABSTAIN`, cutoff sonrası/gelecekse veya çelişkiliyse `BLOCKED` olur.
- `scoreDefinitionId` manifest/chain kanıtına bağlıdır; yalnız `scope.scoreDefinitionId` verilmesi yeterli değildir (`score_definition_missing` → `ABSTAIN`, çelişki → `BLOCKED`).
- Feature snapshot kimliği (`featureSnapshotId`) yeniden hesaplanan B4 label çıktısından alınır ve kanıt kaydına yazılır.
- Eksik, çelişkili veya gelecekteki kanıtta panel `ABSTAIN`/`BLOCKED` döner; `labelValid`/`modelFitEligible` kanıt yerine geçmez.

Testler `tests/akelma-checkpoints.test.cjs` içindeki A00-1b/A00-1c regresyonlarıdır.
