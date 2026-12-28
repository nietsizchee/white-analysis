# B4.2 bağımsız öğrenme etiketleri

`server/analysis-b4-labels.mjs`, saf ve offline `buildLabels(audit, b1, b3, evidence)` fonksiyonunu yayımlar. Ağ, D1, Worker, portföy, emir, model eğitimi, strateji optimizasyonu veya ekonomik performans iddiası içermez. Girdi nesneleri değiştirilmez; `canTrade` ve `canChangePolicy` her durumda `false`dır.

## Girdi ve doğrulama

- `audit`: B4.1 `auditSnapshot` çıktısı.
- `b1`, `b3`: aynı veri snapshot’ından `buildAnalysisB1Report` ve `buildAnalysisB3Report` ile yeniden hesaplanmış raporlar.
- `evidence`: snapshot kanıtı, scope/cutoff/target-rule kanıtı ve isteğe bağlı erişim, Astra net ve training-cutoff kanıtları.

`evidence.merged` ve `evidence.manifest` verilirse B4.1 audit ile B1/B3 raporları yeniden hesaplanır ve supplied raporlarla karşılaştırılır. Eğitim uygunluğu yalnız supplied hash beyanıyla açılmaz: recomputed audit `OK`, supplied audit `OK`, rapor/snapshot/scope/cutoff/target-rule eşleşmesi ve eksiksiz kanıt gerekir. Recomputed audit `ABSTAIN` ise supplied `OK` eğitim açmaz; supplied audit `ABSTAIN` ise recomputed `OK` da eğitim açmaz. Aksi halde evidence snapshot ID/hash, audit snapshot ID ile eşleşmelidir. Snapshot, scope, input sayımı, cutoff veya target-rule uyuşmazlığı etiket üretmez. `audit.status === "BLOCKED"` ise `labels`, `overallLabels` ve `trainingLabels` boş döner.

`ABSTAIN` auditte geçerli betimsel gross etiket korunabilir; `trainingSuitability` `unknown`, `trainingEligible`, `modelFitEligible` ve `learnable` false’dır. `labelValid` gross etiketin geçerliliğini, `modelFitEligible` ise eğitim uygunluğunu ayrı taşır. Zamanlar UTC milisaniyedir.

## Çıktı

- `labels` / `strategyLabels`: her `C=(experimentId,scanTime,symbol,strategy)` ve 1/4/24h için ayrı kayıt.
- `overallLabels` / `pooledLabels`: her tekil `K=(experimentId,scanTime,symbol)` ve ufuk için pooled kayıt; `components`, conflict ve mixed durumları korunur.
- `allLabels` / `records`: iki listenin birleşimi.
- `trainingLabels` / `trainingPooledLabels`: varsayılan eğitim listesi, tekil `K + horizon`; mixed/conflict/uygun olmayanlar hariç.
- `trainingStrategyLabels` / `trainingSets.strategy`: ayrı strateji eğitim listesi; pooled ve strategy kayıtları birleştirilmez. `trainingSets.pooled` pooled listeyi taşır.
- `realizedNet`: gün bazında tekil doğrulanmış realized trade registry’si; ufuk toplamları toplanmaz.
- `featureSnapshotId`: yalnız karar-anı aday/scan/feature/version kanıtından türetilir; follow-up, realized, journal veya label değişikliği bu kimliği değiştirmez. `labelSnapshotId`: label/realized içerik hash’idir. Feature ve label depoları ayrıdır.

Her kayıt ve her alt etiket en az `status`, `value`, `unit`, `reasonCodes`, `source`, `evidenceIds`, `availableAt` ve `endAt` alanlarını taşır. Bilinmeyen değer `null`dır; sıfır ile karıştırılmaz.

## Gross etiket

B1 `core_at_or_after` hedefi birebir kullanılır:

```text
targetTime = decisionTime + horizonHours * 3600000
targetCloseTime = ceil(targetTime / 300000) * 300000
```

`strict_after` ayrı target-rule olarak kabul edilir. `endAt`, gerçek hedef mum kapanış zamanıdır.

Yalnız B1 `valid`, doğru hedef/kapanış, `observedAt <= cutoff` ve pozitif entry/close fiyatlarıyla:

```text
G = 100 * (targetClose / entryRef - 1)
Y = G > 0
```

`G=0` için `Y=false`, `zero=true` ve `direction="zero"` ayrı tutulur. Eksik, gecikmiş, invalid, immature veya conflict sonucu `G/Y/null` contract’ı uygulanır.

`availableAt = max(targetCloseTime, observedAt, firstVerifiedAccessAt)` hesaplanır. İlk erişim yalnız açık provenance, aday+ufuk eşliği, cutoff kontrolü ve çelişkisiz kayıtlarla verified sayılır; scalar timestamp veya acquisition zamanı tek başına yeterli değildir. Reliable snapshot acquisition fallback’i de aynı scoped provenance şartlarını ister. Kanıt yoksa veya kayıtlar çatışıyorsa `availableAt=null` ve öğrenilebilirlik false’dır. `availableAt` training cutoff’tan sonraysa etiket geç erişim olarak işaretlenir ve eski training kesimine alınmaz.

## Astra hipotetik net etiket

Net etiket ayrı ve varsayımsaldır:

```text
D = q * A(q) * (1 + sBuy) * (1 + fBuy)
V = q * B(q) * (1 - sSell) * (1 - fSell)
N = 100 * (V / D - 1)
Ynet = N > 0
```

`A(q)` ask derinliğinden, `B(q)` bid derinliğinden quantity-weighted ortalama fiyatla hesaplanır. Spread ayrıca ikinci kez düşülmez. Tam kanıt olmadan `N/Ynet=null` ve reason code döner; varsayılan fee, fiyat veya sıfır uydurulmaz.

Kanıt şu koşulları sağlamalıdır:

- gerçek tarihli iki taraflı ask/bid defteri ve yeterli derinlik;
- pozitif quantity, lot step ve minNotional;
- execution/quote zamanları, latency ve max quote age;
- buy/sell fee ve slippage oranları ile fee/slippage/ledger/execution provenance;
- belirsiz execution zamanı, eski quote, yetersiz derinlik veya lot/minNotional ihlali varsa null.

Sentetik kanıt biçimi:

```json
{
  "candidateId": "c-a-mom",
  "horizonHours": 1,
  "quantity": 2,
  "lotSize": 1,
  "minNotional": 1,
  "executionAt": 1767225601000,
  "quoteAt": 1767225600000,
  "latencyMs": 100,
  "maxQuoteAgeMs": 1000,
  "provenanceVerified": true,
  "fee": { "buy": 0.001, "sell": 0.002, "provenanceVerified": true },
  "slippage": { "buy": 0.0005, "sell": 0.001, "provenanceVerified": true },
  "ledger": {
    "quoteAt": 1767225600000,
    "verified": true,
    "asks": [{ "price": 101, "quantity": 1, "quoteAt": 1767225600000 }],
    "bids": [{ "price": 99, "quantity": 1, "quoteAt": 1767225600000 }]
  }
}
```

## Realized net ve mum yolu

Günlük realized net yalnız B1 `realizedNet.trades` içindeki doğrulanmış, benzersiz, tam kapanmış işlemlerden oluşur. B3 `sharedMulti` ortak işlemi tek sayar; stratejiye rastgele atanmaz. Açık, kısmi, future, çelişkili veya belirsiz işlemler hariçtir. Ufuk net’i yalnız B1 horizon koşullarıyla hesaplanır ve 1/4/24h değerleri toplanmaz.

MFE/MAE ve TP/SL, B1 `candleAnalysis` sonucundan reuse edilir. Tam ve ardışık kapalı 5m mum serisi olmadan değer üretmez; yol gap’i/open candle veri yetersizliğidir. Aynı mumda TP ve SL ilk teması `ambiguous` olur ve `fillGuaranteed=false` kalır.

## Sınırlamalar

Bu modül betimsel etiket ve kanıt denetimi üretir; model eğitmez, etiketleri feature deposuna yazmaz, tahmin veya optimum eşik önermez. B2’nin mutable follow-up/late-arrival uyarıları ve kesin cross-table snapshot bulunmaması sınırlamaları korunur.
