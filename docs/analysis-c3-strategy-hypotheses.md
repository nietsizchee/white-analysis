# C3.1 kontrollü strateji hipotezi üretimi

`server/analysis-c3-strategy-hypotheses.mjs`, C1 gösterge registry, C2.1 piyasa rejimi ve B4.3 hipotez altyapısıyla uyumlu, çevrimdışı ve salt araştırma modülüdür. Sonlu ve önceden sabit hipotez şablonları üretir; veriye göre eşik, koşul veya şablon değiştirmez. Hiçbir hipotezi kazanan ilan etmez, canlı politikayı, ağırlığı veya eşiği değiştirmez ve işlem emri üretmez. Ağ, D1, ücretli servis, Testnet, portföy veya gerçek emir yolu yoktur.

## Protokol ve sabitler

`C3_1_PROTOCOL` ve `C3_1_PROTOCOL_HASH` sabittir:

- aileler: `trend`, `momentum`, `pullback`, `breakout`, `volume_liquidity` (her ailede iki şablon, toplam 10);
- zaman dilimleri: `15m`, `1h`;
- `minDiscoverySamples=10`, `minIndependentTimeBlocks=2`, `timeBlockHours=25`, blok aralığı `24h+5m`;
- `purgeGapMs = embargoMs = 24h+5m` (B4.4a),
- `alpha=0.05`, çoklu karşılaştırma yöntemleri `holm` ve `bonferroni`, `bootstrapIterations=10000`;
- birincil metrik `net_realized_expectancy_after_costs`, ufuk 4s;
- maliyet/risk: 1000 USDT başlangıç sermayesi, iki yönlü 10 bps komisyon, 5 bps kayma, ATR stop 2×, risk/kazanç 2R, işlem başına %1 risk, azami pozisyon %5;
- C1 registry sürümü/parmak izi, C2.1 rejim sürümü/kural hash'i ve B4.3 review sürümü protokole bağlıdır.

Çağıran `thresholdOverrides`, `templateOverrides`, `ruleOverrides`, `protocolOverrides`, `lateThresholdChanges` gibi alanlar verirse rapor `rule_override_forbidden` ile `ABSTAIN` olur. `options` parametresi kural veya eşik değiştirmek için kullanılamaz.

## Hipotez şablonları

Her şablon sabit `hypothesisId`, `version`, `templateHash`, `family`, başlık, yön, zaman dilimi, izin verilen rejimler, gerekli C1 göstergeleri, açık matematiksel koşullar, karar-anı veri kanıtı kuralları, maliyet/risk varsayımları, geçersizlik koşulları, test planı ve yanlışlama koşulu taşır.

| Hipotez kimliği | Aile | Zaman dilimi | İzin verilen rejim |
| --- | --- | --- | --- |
| `c3.1-trend-ema21-adx-v1` | trend | 1h | bull, sideways |
| `c3.1-trend-vwap-ema21-stack-v1` | trend | 1h | bull |
| `c3.1-momentum-rsi-macd-v1` | momentum | 1h | bull, sideways |
| `c3.1-momentum-15m-rsi-macd-v1` | momentum | 15m | bull, sideways |
| `c3.1-pullback-ema21-distance-v1` | pullback | 1h | bull |
| `c3.1-pullback-15m-rsi-v1` | pullback | 15m | bull |
| `c3.1-breakout-vwap-distance-v1` | breakout | 1h | bull |
| `c3.1-breakout-15m-macd-v1` | breakout | 15m | bull, sideways |
| `c3.1-volume-liquidity-rvol-v1` | volume_liquidity | 1h | bull, sideways |
| `c3.1-volume-liquidity-rvol5m-vwap-v1` | volume_liquidity | 1h | bull, sideways |

Koşullar `{ left: { indicator, field:"value" }, operator, right: { constant | indicator } }` ve açık `expression` metniyle saklanır. Örnek: `ema21.value > vwap.value`, `adx.value >= 20`, `rvol15m.value >= 1.5`. Şablonlarda `winner=false`, `canTrade=false`, `canChangePolicy=false`, `parameterProposal=null` sabittir. `validateC3_1Templates` hash, aile, gösterge varlığı/kaynak uygunluğu ve güvenlik bayraklarını denetler.

## Girdi sözleşmesi

```json
{
  "scope": { "experimentId": "...", "collectionPeriod": "...", "scoreDefinitionId": "..." },
  "cutoff": 1790000000000,
  "synthetic": false,
  "boundaries": {
    "discoveryStartAt": 0,
    "discoveryEndAt": 0,
    "validationStartAt": 0,
    "validationEndAt": 0,
    "holdoutStartAt": 0,
    "holdoutEndAt": 0
  },
  "c1Registry": { "version": "...", "fingerprint": "..." },
  "regimeReports": [],
  "regimeInputs": [],
  "b4Review": {
    "protocol": { "version": "...", "cutoff": 0, "scope": {}, "evidenceVerified": true, "reviewAfter": 0 },
    "report": { "version": "...", "status": "OK", "protocolHash": "...", "findings": [], "hypotheses": [] }
  },
  "observations": [],
  "triedFamily": [],
  "multipleComparisons": null
}
```

### C1 registry doğrulaması

Registry parmak izi `analysis-c1-registry.mjs` içeriğinden yerel olarak yeniden hesaplanır ve sabit `ANALYSIS_C1_REGISTRY_FINGERPRINT` ile karşılaştırılır. Çağıranın verdiği sürüm/parmak izi bu yeniden hesaba eşit değilse `c1_registry_version_mismatch` veya `c1_registry_fingerprint_mismatch` ile `ABSTAIN` olur. Şablon göstergeleri registry'de olmalı ve doğrulanmış kaynağı bulunmalıdır.

### C2.1 piyasa rejimi zinciri

Her rejim raporu, eşleşen ham `regimeInputs` girdisiyle `evaluateMarketRegime` yeniden çağrılarak doğrulanır. `canonicalHash`, `evidenceHash`, `rulesHash`, `status`, `regime`, `decisionTime` ve `cutoff` birebir eşleşmelidir. Sürüm, kural hash'i, C1 bağlantısı, kapsam ve cutoff da denetlenir. Çağıranın OK/hash beyanı tek başına kanıt değildir.

- Rejim ataması yalnız karar anındaki (`decisionTime`) doğrulanmış C2.1 raporundan okunur.
- Aynı `decisionTime` için çelişen iki geçerli rapor `c2_regime_conflict` üretir.
- `unknown` veya `ABSTAIN` rejim raporu `c2_regime_not_ok` üretir.
- Keşif penceresi dışındaki rapor `regime_outside_discovery_window`; kilitli holdout içindeki rapor `holdout_data_rejected`; cutoff sonrası rapor `evidence_after_cutoff` üretir.
- Rejim çıkarımında sonuç etiketi kullanımı yasaktır; ilgili bayraklar `c2_regime_outcome_derivation` üretir.

### B4.3 review zinciri

`b4Review.protocol` ve `report` birlikte doğrulanır. Protokol hash'i B4.3 ile aynı sırasız-kanonik hash kuralıyla yeniden hesaplanır; `report.protocolHash` ve varsa `protocol.protocolHash` eşleşmelidir. `evidenceVerified=true`, `reviewAfter` varlığı, `status="OK"`, kapsam, cutoff, güvenlik bayrakları ve her finding'in `findingId`/`hypothesisId` hash'i yeniden hesaplanır. `report.hypotheses` kimlikleri `HYPOTHESIS` finding'leriyle eşleşmelidir. `BLOCKED` review `b4_review_blocked` üretir. Eksik review `b4_review_evidence_missing` ile `ABSTAIN` olur.

## Keşif, doğrulama ve holdout ayrımı

`boundaries` sabit ve kronolojik olmalıdır:

```text
discoveryStart < discoveryEnd < validationStart < validationEnd < holdoutStart < holdoutEnd
validationStart - discoveryEnd >= 24h + 5m
holdoutStart - validationEnd >= 24h + 5m
```

Eksik sınır `discovery_boundary_missing` / `validation_boundary_missing` / `holdout_boundary_missing`; sıra hatası `predeclared_boundaries_invalid`; yetersiz boşluk `discovery_validation_gap_insufficient`, `validation_holdout_gap_insufficient` ve `purge_gap_insufficient`; sırasıyla `ABSTAIN` üretir. `useOutcomes`, `outcomeDerivedHypotheses`, `assignRegimeAfterOutcome` gibi bayraklar `outcome_label_derivation_forbidden`; `useHoldout`, `readHoldout`, `holdoutUnlocked` gibi bayraklar `holdout_use_forbidden` üretir.

Hipotez koşulları yalnız keşif dönemindeki karar-anı kanıtıyla değerlendirilir. Doğrulama ve holdout dönemindeki gözlemler kullanılmaz; gözlemler `outsideDiscovery`, `holdout`, `afterCutoff` olarak reddedilip sayılır ve hipotez kanıtına girmez.

## Karar-anı gözlem kanıtı

Her gözlem `experimentId`, `collectionPeriod`, `scoreDefinitionId`, `scanTime`, `symbol`, `decisionTime`, `regime` ve `indicators` taşır. `indicators` liste ya da `id -> alanlar` nesnesi olabilir; her kanıt şunları içerir:

- `indicatorId` (C1 registry'de bulunmalı),
- sonlu `value`,
- `eventTime <= asOf <= availableAt <= decisionTime <= cutoff`,
- registry kaynağıyla eşleşen `sourceVersion` (ve varsa `source`).

Kurallara uymayan gösterge kanıtı geçersizdir. Aynı gösterge için çelişkili/çift kayıt geçersiz sayılır. Gözlem `decisionTime` için doğrulanmış C2.1 rejimi olmalı ve gözlem rejimi bu rejimle aynı olmalıdır. `scanTime` zorunludur ve `scanTime <= decisionTime` olmalıdır (örnek: 10:00 UTC tarama, 10:02 UTC karar); eksik `scanTime` `scanTimeMissing`, gelecekteki `scanTime` `scanTimeFuture` olarak sayılır ve gözlem dışlanır. Kapsam uyuşmazlığı, bilinmeyen rejim, eksik rejim veya rejim çelişkisi gözlemi dışlar; eksik veri tahmin edilmez.

Bir şablon için uygun gözlemler izin verilen rejimde olan ve tüm gerekli göstergeleri geçerli olan gözlemlerdir. En az 10 uygun gözlem ve en az 2 bağımsız zaman bloğu gerekir; aksi halde o hipotez ve rapor `ABSTAIN` olur. Aynı karar anındaki farklı semboller bağımsız zaman bloğu sayılmaz.

## Denenen hipotez ailesi ve çoklu karşılaştırma defteri

`triedFamily` tüm 10 şablon kimliğini tam ve tek kez içermelidir. Eksik `tried_family_incomplete`, tekrar `tried_family_duplicate`, bilinmeyen kimlik `tried_family_unknown`, hiç bildirilmemiş `tried_family_missing` üretir. Çağıran bir defter verirse modülün hesapladığı defterle aynı olmalıdır; aksi halde `multiple_comparison_ledger_mismatch`, alfa/yöntem değişikliğinde ayrıca `rule_override_forbidden` oluşur.

Modül her şablon için sıralı giriş üretir: `order`, `familySize`, `alpha=0.05`, `bonferroniThreshold = alpha/m`, `holmThreshold = alpha/(m-order+1)`. `pValue`, `adjustedPValue` ve `decision` değerlendirilmemiştir (`null` / `not_evaluated_no_outcome_used`); `winner=null`, `evaluated=false`, `outcomeUsed=false`, `canDeclareWinner=false` sabittir. Sonuç değerlendirmesi bu modülün işi değildir.

## Sentetik kanıt

Rejim ham girdisi/raporu veya B4.3 review'i `synthetic=true` işaretliyse rapor `synthetic=true`, `scientificEvidence=false`, `evidenceStatus="SYNTHETIC_NOT_SCIENTIFIC_EVIDENCE"` taşır ve bilimsel kanıt sayılmaz. Sentetik zincir için çağıran `synthetic=false` derse `synthetic_mismatch` ile `ABSTAIN` olur. Gerçek zincirde `synthetic=true` beyanı da aynı şekilde çelişki sayılır.

## Çıktı ve API

Dışa aktarılanlar: `generateStrategyHypotheses`, `evaluateC3_1`, `buildStrategyHypotheses`, `generateC3Hypotheses`, `listHypothesisTemplates`, `getHypothesisTemplate`, `getC3_1TemplateCatalogue`, `validateC3_1Templates`, `getC3_1Protocol`, sabitler (`ANALYSIS_C3_1_VERSION`, `C3_1_PROTOCOL`, `C3_1_PROTOCOL_HASH`, `HYPOTHESIS_TEMPLATES`, `HYPOTHESIS_TEMPLATE_IDS`, `C3_1_FAMILIES`, `C3_1_REGIMES`, `C3_1_TIMEFRAMES`, `ANALYSIS_C3_1_SAFETY`).

Çıktı: `version`, `schemaVersion`, `protocolVersion`, `protocolHash`, `protocol`, tüm güvenlik bayrakları, `status` (`OK`/`ABSTAIN`), `abstain`, `synthetic`, `scientificEvidence`, `evidenceStatus`, `reasons`, `scope`, `cutoff`, `boundaries`, `confirmations`, `templateCatalogue`, `hypotheses`, `hypothesisCount`, `triedFamily`, `multipleComparisons`, `sources` (`c1`, `c2Regime`, `b4Review`, `observations`), `evidenceHash`, `limitations`, `canonicalHash`.

Her hipotez şablon alanlarını, `hypothesisStatus` (`HYPOTHESIS_READY_FOR_TEST` veya `ABSTAIN`), `evidence` (uygun örneklem, bağımsız blok, dışlanan sayıları, `abstainReasons`, `evidenceDigest`, `outcomeUsed=false`, `holdoutUsed=false`) ve `hypothesisHash` taşır. `winner=false`, `canTrade=false`, `canChangePolicy=false`, `parameterProposal=null` sabittir. Çıktı derin dondurulmuştur; girdi dizisi sırası sonucu değiştirmez.

## Testler

`tests/analysis-c3-strategy-hypotheses.test.cjs` altı test içerir: sabit katalog/determinizm, C1/C2.1/B4.3 kaynak zinciri bozulmaları, gelecek/doğrulama/holdout ve kural bayrağı reddi, sentetik ayrımı, denenen aile/çoklu karşılaştırma defteri, eksik/çelişkili kanıt ve küçük örneklem `ABSTAIN`. Mevcut C1/C2/B4 testleri korunur.

## Sınırlamalar

- Bu modül hipotez şablonlarını denetler ve test için hazır işaretler; sonucu ölçmez, p-değeri hesaplamaz, model eğitmez ve kazanan seçmez.
- C2.1 raporları ham girdiden yeniden çalıştırılarak doğrulanır; bu işlem yalnız sağlanan rejim kanıtı kadar kapsamlıdır.
- Eksik veri doldurulmaz, ileri taşınmaz veya interpolasyon yapılmaz.
- Ağ, D1, ücretli servis, Testnet, portföy, gerçek emir, main, canlı site ve diğer worktree'ler bu modülden etkilenmez.
