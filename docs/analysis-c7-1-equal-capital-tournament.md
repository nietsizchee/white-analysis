# AKELMA C7.1 — Eşit Sermayeli Bağımsız Sanal Strateji Turnuvası

## Amaç ve kapsam

C7.1, 13 ayrı ve bağımsız sanal defterin aynı koşullarla çalıştırılacağı çevrimdışı araştırma
deney sözleşmesini tanımlar:

- **Champion** (B4.6 eşit sermayeli replay)
- **10 sabit hipotez** (C3.1/C3.2 sabit hipotez şablonları)
- **DCA** ve **Grid** (B4.6 parametrik stratejileri)

Bu checkpoint yalnız deney sözleşmesi ve bağımsız defter muhasebesini doğrular. Sıralama,
kazanan, promosyon, ağırlık değişikliği, yatırım sinyali veya gerçek emir üretmez.
Çıktıda daima `order=null`, `canTrade=false`, `ranking=null`, `winner=null`,
`promotion=false`, `weightChange=false` bulunur.

Modül: `server/analysis-c7-1-equal-capital-tournament.mjs`
Testler: `tests/analysis-c7-1-equal-capital-tournament.test.cjs`

## Yeniden kullanılan kaynaklar (yeniden yazılmadı)

Mevcut uygulamalar kopyalanmaz veya yeniden yazılmaz; yalnız sabit kimlik, sürüm ve protokol
hash'leri referans alınır:

| Defter grubu | Kaynak modül | Sürüm / protokol |
| --- | --- | --- |
| `champion`, `dca`, `grid` | `server/analysis-b4-replay.mjs` | `ANALYSIS_B4_REPLAY_VERSION` |
| 10 hipotez | `server/analysis-c3-strategy-replay.mjs` + `server/analysis-c3-strategy-hypotheses.mjs` | `ANALYSIS_C3_2_VERSION`, `C3_2_PROTOCOL_HASH` |

Farklı protokoller eşdeğer sayılmaz: `protocolEquivalenceClaimed=false`,
`sourceProtocolsDistinct=true`. Her defter kaynağını `sourceModule`, `version`, `strategyId`,
`protocolHash` (gerekiyorsa), `instrumentRulesHash` ve `execution` sözleşmesiyle beyan eder.
Beyan eksik veya uyumsuzsa rapor `NOT_COMPARABLE` ve `ABSTAIN` olur.

## Ortak icra sözleşmesi

13 defterin tamamı aynı başlangıç sermayesi, dönem, evren, kronolojik piyasa olayları ve
maliyet kurallarıyla sınanır. Çağıran kendi kurallarını/override'larını dayatamaz; bu alanlar
`rule_override_or_forbidden_field` ile reddedilir.

| Kural | Değer |
| --- | --- |
| Başlangıç sermayesi | 1000 USDT / bağımsız defter |
| Dönem ve kesim | `period {startAt, endAt}`, `cutoff` |
| Evren | Ortak `universe` |
| Emir başına toplam giriş maliyeti | ≤ 50 USDT (gross + slippage + fee) |
| Eşzamanlı açık pozisyon | ≤ 20 |
| Alış/satış komisyonu | 0.001 (her iki yönde) |
| Alış/satış kayması | 0.0005 (her iki yönde) |
| Lot / tick / minNotional | Ortak `instrumentRules`, `hashInstrumentRules` ile bağlı |
| Kotasyon yaşı | ≤ 60000 ms (`quoteMaxAgeMs`) |

İcra sözleşmesi hash'i: `C7_1_EXECUTION_CONTRACT_HASH`.

## Bağımsız defter muhasebesi

Her defterin kendi nakit, rezervasyon, açık/kapalı pozisyon, gerçekleşmiş net P/L, ücret,
kayma, bilinmeyen ve kapsam durumu vardır. Defterler arasında sermaye, pozisyon, emir veya
P/L transferi yoktur; bir defterin emri diğerini etkilemez.

- **Doldurma yalnız doğrulanmış derinlikten**: alışlar `asks`, satışlar `bids` seviyelerinden
  miktar ağırlıklı ortalama fiyatla doldurulur. OHLC, mum fiyatı veya çağıranın verdiği
  `price` alanı doldurma için kullanılmaz (`ohlc_fill_forbidden`,
  `caller_fill_price_forbidden`).
- **Derinlik eksik veya yetersizse** doldurma yoktur; emir `unknownOrders` altında sayılır ve
  rapor `unknown_execution_evidence` ile `ABSTAIN` olur. Eksik derinlik sıfır maliyetli
  hayali doldurma üretmez.
- **Rezervasyon akışı**: alış emri `freeCash → reserved → costBasis` akışıyla izlenir;
  toplam giriş maliyeti (gross + slippage + fee) 50 USDT'yi aşamaz (`order_notional_exceeded`).
- **Muhasebe kimliği**: her defter için
  `freeCash + reserved + openCostBasis = 1000 + realizedNetPnl` doğrulanır
  (`accountingIdentityVerified`). Kimlik bozulursa `accounting_identity_mismatch` ile ABSTAIN.
- **Kapanış**: satışta net gelir (gross − slippage − fee) ile orantılı maliyet tabanı
  çıkarılır; gerçekleşmiş net P/L yalnız kapanmış işlemlerden gelir. Açık pozisyonun
  gerçekleşmemiş değeri P/L'e yazılmaz.
- **Sınırlar**: lot adımına uymayan emir (`lot_step_mismatch`), minNotional altı emir
  (`min_notional_not_met`), 20 pozisyon üstü (`max_positions_exceeded`), yetersiz pozisyon
  (`insufficient_position`) ve yetersiz nakit (`insufficient_cash`) reddedilir; ret emri
  nakit/P/L değiştirmez.
- **Çift sayım yok**: aynı olay kimliği ve aynı içerikli olay `duplicateEvents` altında bir kez
  sayılır; aynı içerikli emir bir kez işlenir. Aynı kimlikle çelişen olay/emir
  `event_conflict` / `order_conflict` ile ABSTAIN olur.
- **Parametre değişimi ve sermaye transferi yok**: `transfers`, `deposit`, `withdraw`,
  `lateParameterChanges`, `protocolChanges` ve ağırlık/sıralama override'ları reddedilir.

## Zaman, kapsam ve kanıt zinciri

Her olay için `K {experimentId, scanTime, symbol}`, `scanTime`, `decisionTime`, `scanKey`,
`symbol`, `scope` ve `cutoff` doğrulanır:

- `eventTime <= asOf <= availableAt <= decisionTime` ve `availableAt <= cutoff` olmalıdır.
  İhlal `future_evidence` / `time_order_invalid` / `future_evidence_after_cutoff` ile ABSTAIN.
- Kotasyon zamanı `quoteAt === asOf` ve `decisionTime - quoteAt <= 60000` olmalıdır; eski
  kotasyon `quote_stale` ile bilinmeyen sayılır.
- Olayın `decisionTime`, `eventTime`, `availableAt` ve `scanTime` değerleri dönem içinde
  olmalıdır (`event_outside_period`); `period.endAt > cutoff` ise `period_after_cutoff`.
- Alış/satış kitabında çapraz kitap (`quote_crossed_book`), tick hizasızlığı
  (`quote_tick_misaligned`) ve geçersiz derinlik reddedilir.
- **Çağıran `verified` / `hash` / `status` / `results` iddiaları tek başına kanıt değildir**;
  `ignoredCallerClaims` altına yazılır, `callerClaimsTrusted=false`. Opsiyonel
  `ledgerReports` yeniden hesapla karşılaştırılır; çelişki `ledger_report_conflict` ile
  ABSTAIN olur.

## Sentetik fixture ve gerçek kaynak ayrımı

- `synthetic=true` (fixture/sentetik): rapor `status=OK` olabilir ancak sonuç açıkça
  `syntheticFixtureLabel=FIXTURE_SYNTHETIC`, `evidenceStatus=SYNTHETIC_FIXTURE_NOT_REAL_MARKET`,
  `realMarketResultsStatus=SYNTHETIC_FIXTURE`, `marketResultsAreReal=false` olarak etiketlenir.
  `scientificEvidence` her zaman `false`'dur.
- `synthetic=false` (gerçek piyasa iddiası): `rawSourceManifest` zorunludur. Her olay için
  `eventId`, `provider`, `sourceVersion`, `recordHash` (`hashEventRecord(event)`) ve
  `retrievedAt` (`availableAt <= retrievedAt <= decisionTime`) gerekir. Manifest yoksa,
  hash uyuşmazsa veya edinim zamanı geçersizse sonuç `ABSTAIN`, `evidenceStatus=UNVERIFIED_RAW_SOURCE`,
  `realMarketResultsStatus=UNKNOWN` olur; defter sonucu gösterilmez.
- Manifest doğrulanırsa `rawSourceManifestStatus=VERIFIED_OFFLINE_RAW_SOURCE` ve
  `realMarketResultsStatus=VERIFIED_RAW_SOURCE_RESEARCH_ONLY` olur; bu hâlâ araştırma amaçlıdır.

## C4/C5/C6 politikası

- **C4/C5 profilleri** (giriş/çıkış ve risk profilleri) yalnızca `C7_1_RESEARCH_PROFILE_REFS`
  içindeki donmuş sürüm ve protokol hash'iyle, `frozen=true` olarak araştırma referansı
  şeklinde bağlanabilir. `changesTournamentRules=false`; ağırlık/parametre override'ı reddedilir
  (`research_profile_override_forbidden`, `research_profile_not_frozen`,
  `research_profile_mismatch`).
- **C6 katkısı** bu modülde gerçek doğrulanmış kaynakla bağlanamaz. `usesC6`,
  `usesC6Contribution`, `c6ContributionUsed` veya C6 profili kullanılırsa rapor
  `c6_contribution_not_verified_real_source` ile ABSTAIN olur.

## Çıktı ve güvenlik bayrakları

Rapor `protocolHash`, `executionContractHash`, `evidenceHash` ve `canonicalHash` içerir;
`verifyC7_1CanonicalHash(report)` ile doğrulanır. Hash giriş olay sırasından bağımsızdır.
`C7_1_SAFETY` ve rapor alanları; sıralama, kazanan, promosyon, ağırlık değişikliği, canlı
sinyal, gerçek emir, Testnet, D1 yazımı, ağ kullanımı ve ücretli servis olmadığını garanti eder.
Holdout, promosyon ve parametre optimizasyonu kullanımı yasaktır.

## Sınırlar ve testler

Bu checkpoint:
- Gerçek piyasa verisi çekmez; yalnız verilen olay/derinlik kanıtını işler.
- C4/C5/C6 hesaplarını çalıştırmaz; yalnız politika ve referans doğrulaması yapar.
- Canlı emir, portföy, D1 veya dağıtım değişikliği yapmaz.

`tests/analysis-c7-1-equal-capital-tournament.test.cjs` şunları kapsar: 13 bağımsız eşit
sermayeli defter, ortak maliyet/limit kuralları (50 USDT, 20 pozisyon, lot/tick/minNotional),
deterministik ve olay sırasından bağımsız defter + hash doğrulama, gelecek verisi/zaman
sızıntısı/dönem sınırları, eksik ve kısmi derinlikte hayali doldurma olmaması, OHLC/çağıran
fiyat reddi, protokol uyumsuzluğu/eksik beyan `NOT_COMPARABLE`, sermaye transferi ve geç
parametre değişikliği reddi, C6 kullanım reddi, donmuş C4/C5 profili, çağıran
`verified/hash` yok sayma, `ledgerReports` çelişkisi, sentetik fixture etiketi ile
doğrulanmamış/doğrulanmış gerçek kaynak ayrımı ve sabit güvenlik/çıktı bayrakları.
