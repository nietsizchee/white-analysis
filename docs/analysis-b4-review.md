# B4.3 karar review ve bilimsel hipotez kaydı

`server/analysis-b4-review.mjs`, yerel ve saf `reviewDecisions(dataset, protocol)` fonksiyonunu yayımlar. Girdi B4.1 audit ve B4.2 label verisidir; ağ, D1, Worker, portföy replay, model fit, strateji optimizasyonu, gerçek emir veya otomatik işlem yetkisi içermez. `canTrade` ve `canChangePolicy` her durumda `false`dır.

## Girdi ve protocol

Dataset şu biçimlerden biri olabilir:

```json
{
  "audit": { "status": "OK" },
  "labels": { "labels": [], "overallLabels": [], "realizedNet": {} },
  "b1": {},
  "b3": {},
  "merged": {},
  "manifest": {}
}
```

`labels` doğrudan B4.2 çıktısı da olabilir; `labelReport`/`labelData` alias’ları desteklenir. Eksikse ve `audit`, `b1`, `b3`, `evidence` mevcutsa B4.2 `buildLabels` yerel olarak çağırılır.

Protocol zorunlu alanları:

- `version`: sürümlü protocol kimliği;
- `cutoff` veya `evidenceCutoff`: açık UTC kesim zamanı (ms veya ISO);
- `scope.experimentId` ve `scope.collectionPeriod`;
- `evidenceVerified: true`;
- dataset snapshot’larıyla eşleşen isteğe bağlı `snapshotId`, `labelSnapshotId`, `featureSnapshotId`.

`reviewAfter`, `supersedesId`, `previousFindings`, `computedAt` ve `alternatives` isteğe bağlıdır. `computedAt` finding hash’ine girmez; explicit verilirse rapor alanında korunur. Aynı veri ve protocol aynı finding hash’lerini üretir; girdi dizisi sıralaması sonucu değiştirmez.

## Durum kuralları

- `BLOCKED`: sadece hata raporu döner; finding/hypothesis listesi boştur. Audit/label BLOCKED, snapshot/scope/cutoff uyuşmazlığı, doğrulanmış kural ihlali veya conflict identity bu sınıfa girer.
- `ABSTAIN`: geçerli betimsel kayıtlar ve descriptive özet korunur; katsayı, threshold, trade recommendation ve parameter proposal `null`dır. Eksik recomputed training kanıtı, feature kanıtı veya protocol kanıtı hypothesis açmaz.
- `HYPOTHESIS`: yalnız en az iki bağımsız zaman bloğu, hem positive hem negative valid gözlem, feature kanıtı, alternatif açıklamalar ve uygulanabilir karşılaştırıcı varsa üretilir. Bu bir strateji ayarı veya işlem onaycı değildir.

## Kimlikler ve ufuklar

- Pooled gözlem: `K = (experimentId, scanTime, symbol)` ve horizon;
- Strateji gözlemi: `C = (experimentId, scanTime, symbol, strategy)` ve horizon;
- Realized işlem: benzersiz `tradeId`.

1, 4 ve 24 saat ufukları ayrıdır. Aynı `K` içindeki stratejiler pooled tek gözlem olarak korunur; conflict/mixed kayıtlar sessizce seçilmez. Aynı trade birden fazla stratejide çift toplam yapılmaz; shared/multi işlem ayrı işaretlenir.

## Sayımlar ve bounds

Her finding ve descriptive özet şu alanları taşır:

- `D`: due kayıt sayısı;
- `V`: geçerli gross kayıt sayısı;
- `F`: yalnız due ve geçerli (`valid`) olan feature-doğrulanmış kayıt sayısı;
- `W`: positive valid sayısı; ayrıca zero ve negative sayıları;
- missing, immature, invalid, conflict, mixed, pending ve unknown kalite sayıları;
- decision/strategy/trade/symbol/time blok sayıları; `independentBlocks = null` ve `independenceClaimed = false`dır. Zaman blokları gerçek `endAt` ile en az `24h + 5m` aralıklı kayıtlardan sayılır; aynı scan içindeki farklı sembol veya stratejiler ayrı bağımsız gözlem değildir. Yetersiz zamanda `insufficient_time_blocks` deficiency üretilir.

```text
V/D = validDueRatio
F/D = featureDueRatio
positive-share lower = W/D
positive-share upper = (W + D - V)/D
```

`D=0` ise bounds `null`dır. Bu sınırlar varsayımsız positive-share bounds’tır; CI, uncertainty veya p-değeri değildir ve `uncertainty`, `ci`, `pValue` alanları `null` kalır.

## Karar grupları, gross/net/path

`accepted`, `marketRisk`, `other_rejected`, `skipped`, `mixed` ve `unknown` ayrı gruplanır. Sonraki filtre, kapasite veya sıralama kanıtı yoksa kaçırılmış alım iddiası üretilmez.

Gross fiyat hareketi, hipotetik net ve realized net ayrı tutulur. Net yalnız doğrulanmış, benzersiz, tam kapanmış journal işlemi kullanır; açık/kısmi/çelişkili işlemler hariçtir. Ufuk net’i yalnız `closedAt <= targetClose <= cutoff` koşulunu sağlayan işlemlerle hesaplanır. Aynı mumda TP/SL ilk teması `ambiguous` olur, `fillGuaranteed=false` kalır. MFE/MAE ile net kâr arasındaki fark kaçan kesin kazanç sayılmaz.

Loss tek başına sistem hatası, win tek başına doğruluk kanıtı değildir. Kural ihlali yalnız karar-anı risk/plan/işlem izi ve evidence ID’leriyle `BLOCKED` yapar; eksik kanıtta `data_issue`, `normal_risk`, `testable_hypothesis` veya `unknown` kullanılır.

## Regime ve B3 grupları

Regime yalnız araştırma tabakasıdır, trading filtresi değildir:

- BTC15m ve ETH15m ikisi pozitif + breadth `>52`: `positive`;
- ikisi negatif + breadth `<48`: `negative`;
- diğer tam kayıt: `mixed`;
- eksik, invalid, conflict veya future/bozuk zaman kanıtı: `unknown`.

Breadth `market_breadth`/`breadth` alias’ı 0–1 oranı, yalnız açık `*_pct` alias’ı 0–100 olarak yorumlanır. B3 sabit gösterge grupları horizon, reason, strategy, metric/range ve score kökeniyle birlikte descriptive olarak korunur.

## Immutable finding

Her finding şu kimlik ve kanıt alanlarını taşır:

`findingId`, `hypothesisId` (hypothesis ise), `version`, `evidenceCutoff`, `protocolHash`, `snapshotId`, `labelSnapshotId`, `featureSnapshotId`, `scope`, `target`, `horizonHours`, `comparator`, `decisionGroup`, `regime`, `counts`, `coverage`, `effect`, `unit`, `alternativeExplanations`, `deficiency`, `evidenceIds`, `falsificationCondition`, `reviewAfter`, `supersedesId`, `status`, `parameterProposal=null`, `canTrade=false`, `canChangePolicy=false`.

Bilimsel test yapılmadığı için `falsificationCondition` her finding için `null`dır. Eski `previousFindings` immutable olarak korunur. Erken/geç giriş-çıkış karşılaştırması yalnız as-of bağımsız, aynı final valuation, timed ledger, cost, risk, cash, capacity, full path, ranking ve evidence kanıtına sahip alternatif ile yapılır; aksi halde abstain edilir ve hindsight dip/tepe iddiası üretilmez.

## Yerel CLI

```bash
node scripts/analysis-b4-report.mjs \
  --input /path/to/dataset.json \
  --protocol /path/to/protocol.json
```

CLI yalnız yerel JSON dosyalarını okur ve review raporunu stdout’a JSON olarak yazar. Protocol dataset içinde `protocol` alanıyla da verilebilir. Ağ, D1 veya Worker erişimi yoktur.

## Sınırlamalar

Bu modül model eğitmez, tahmin üretmez, optimum eşik veya portföy tavsiyesi vermez. B2’nin mutable follow-up/late-arrival uyarıları ve kesin cross-table snapshot garantisi bulunmaması sınırlamaları korunur. Üretim veri bilgisi uydurulmaz.
