# B3 gösterge ve skor sonuç ilişki raporu

Bu modül yalnızca offline, betimleyici istatistik üretir. Model eğitmez, eşik/strateji/portföy değiştirmez ve optimum kural önermez.

## Girdi ve zaman sınırı

Girdi `mergeAnalysisB2ExportPages` çıktısındaki B2 merge JSON'udur. B1'in valid, `missing_immature`, `pending_overdue`, `missing`, `invalid` ve `conflict` kategorileri kullanılır. Aday, follow-up, scan, experiment, collection period, symbol, strategy, horizon ve decision time eşleşmesi ayrıca denetlenir.

Feature'lar yalnızca candidate satırındaki veya karar anındaki `journal_snapshot_json` alanlarından okunur. Follow-up close price, candle veya gelecekteki snapshot feature üretmek için kullanılmaz. `data_time > decision_time` candidate metriklerini invalid yapar; bozuk/gelecekteki snapshot veya reference timestamp türetilmiş feature'ı reddeder. Karar zamanı kanıtı yoksa as-of bilinmiyor olarak işaretlenir ve target zamanından as-of uydurulmaz. Eksik, geçersiz veya çelişkili değer `null` ve missing/invalid/conflict olarak kalır; 0 değer missing değildir. Girdi zaman damgaları ve export provenance değiştirilmez.

## Sabit aralıklar

Alt sınır varsayılan olarak dahildir, üst sınır hariçtir; tablodaki açık istisnalar ayrıca belirtilmiştir. `server/analysis-b3-indicators.mjs` içindeki `METRIC_DEFINITIONS` ve CLI `--ranges` aynı sözleşmeyi JSON olarak yayımlar.

| Metrik | Aralıklar |
|---|---|
| Skor | `<70`, `70–79`, `80–89`, `90–100` (100 dahil) |
| RSI | `<30`, `30–45`, `45–55`, `55–70` (70 dahil), `>70` |
| ADX | 0–100 geçerli; `<20`, `[20,25)`, `[25,40)`, `[40,60)`, `≥60` (100 dahil) |
| MACD histogram | `negative`, `neutral`, `positive` |
| EMA21 / VWAP uzaklığı | `<-2%`, `-2–0%`, `0–2%`, `≥2%` |
| RVOL 5m / 15m | `<1`, `1–2`, `2–5`, `≥5` |
| ATR / entryPrice | `<1%`, `1–2%`, `2–5%`, `≥5%` |
| BTC / ETH 15m değişimi | `<-1%`, `[-1,-0.5)`, `[-0.5,0)`, `[0,0.5)`, `[0.5,1)`, `≥1%` |
| Breadth | `<48%`, `48–52%` (her iki uç dahil), `>52%` |
| 24h quote hacim (USDT) | `<1M`, `[1M,2M)`, `[2M,5M)`, `[5M,10M)`, `[10M,50M)`, `≥50M` |
| Trend | `up`, `down`, `neutral` |
| Pattern / factors | bilinen boş liste `none`; diğer etiketler ayrı grup |

EMA21/VWAP uzaklığı `(entryPrice − reference) / reference × 100` formülünü kullanır; referansın karar zamanından sonra olması reddedilir. ATR oranı `ATR / entryPrice × 100`dır. `market_breadth` ve `breadth` gibi alias'lar kesin 0–1 oranı olmalıdır ve yüzdeye çevrilir; yalnız `breadth_pct`/`breadthPct` gibi açık yüzde alias'ları 0–100 kabul edilir. 24h hacim D1 quote volume USDT değeridir; base volume'a veya başka bir birime çevirme yapılmaz. Bu aralıklar betimseldir, optimum eşik değildir.

## Gruplama ve istatistik

1/4/24 saat ufukları; accepted, marketRisk, diğer reject/skip; strategy ve collection period ayrı gruplanır. Strategy görünümünde grup anahtarı experimentId, collectionPeriod, horizon, decisionGroup, reason, metricId, rangeId ve strategy alanlarını kullanır. Overall görünüm B1'in experiment + scan + symbol tekilleşmiş overallResults gözlemlerini kullanır; agregasyon anahtarında scanTime, symbol veya strategy yoktur. Böylece farklı sembol/tarama gözlemleri aynı experiment + period bucket'ında pooled edilir, iki strateji tek overall gözlem sayılır ve farklı deneyler karışmaz. Çelişkili strateji/feature değerleri bir gruba zorla atanmaz.

Her grupta toplam, due, valid, due missing, missing_immature, invalid/conflict, metric missing/invalid/conflict, `n`, due coverage, gross mean/median/min/max ve positive/negative/neutral oranları vardır. Due missing ile missing_immature ayrıdır; metrik eksik olsa da horizon kalite sayımlarında metricMissing olarak görünür. `n`, metric ve gross geçerli çiftlerin sayısıdır; 30 altındaki `n` `insufficientSample: true` işaretini üretir. Pattern/factors çok-etiketli olduğundan bu gruplarda observation ve unique candidate sayısı ayrıca gösterilir. Aday/scan/followup eşleştirmeleri Map indeksleriyle yapılır; scanTime ve symbol overall agregasyon anahtarı değildir.

Göstergeler korele olabilir. Bu istatistikler nedensellik, gelecek performansı veya kazanma olasılığı değildir. Gross hareket gerçekleşmiş net P&L değildir. Net P&L B1 geçerlilik kurallarından ayrı, trade ID ile tekilleştirilir; shared/multi trade'ler stratejiye key sırasıyla atanmaz ve ayrı `sharedMulti` grubunda raporlanır.
