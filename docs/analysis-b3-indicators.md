# B3 gösterge ve skor sonuç ilişki raporu

Bu modül yalnızca offline, betimleyici istatistik üretir. Model eğitmez, eşik/strateji/portföy değiştirmez ve optimum kural önermez.

## Girdi ve zaman sınırı

Girdi `mergeAnalysisB2ExportPages` çıktısındaki B2 merge JSON'udur. B1'in valid, `missing_immature`, `pending_overdue`, `missing`, `invalid` ve `conflict` kategorileri kullanılır. Aday, follow-up, scan, experiment, collection period, symbol, strategy, horizon ve decision time eşleşmesi ayrıca denetlenir.

Feature'lar yalnızca candidate satırındaki veya karar anındaki `journal_snapshot_json` alanlarından okunur. Follow-up close price, candle veya gelecekteki snapshot feature üretmek için kullanılmaz. Eksik, geçersiz veya çelişkili değer `null` ve missing/invalid/conflict olarak kalır; 0 değer missing değildir.

## Sabit aralıklar

Alt sınır varsayılan olarak dahildir, üst sınır hariçtir; tablodaki açık istisnalar ayrıca belirtilmiştir. `server/analysis-b3-indicators.mjs` içindeki `METRIC_DEFINITIONS` ve CLI `--ranges` aynı sözleşmeyi JSON olarak yayımlar.

| Metrik | Aralıklar |
|---|---|
| Skor | `<70`, `70–79`, `80–89`, `90–100` (100 dahil) |
| RSI | `<30`, `30–45`, `45–55`, `55–70` (70 dahil), `>70` |
| ADX | `<1`, `1–2`, `2–5`, `≥5` |
| MACD histogram | `negative`, `neutral`, `positive` |
| EMA21 / VWAP uzaklığı | `<-2%`, `-2–0%`, `0–2%`, `≥2%` |
| RVOL 5m / 15m | `<1`, `1–2`, `2–5`, `≥5` |
| ATR / entryPrice | `<1%`, `1–2%`, `2–5%`, `≥5%` |
| BTC / ETH 15m değişimi | `<-2%`, `-2–0%`, `0–2%`, `≥2%` |
| Breadth | `<48%`, `48–52%` (her iki uç dahil), `>52%` |
| 24h hacim | `<1k`, `1k–10k`, `10k–100k`, `≥100k` (girdi birimi) |
| Trend | `up`, `down`, `neutral` |
| Pattern / factors | bilinen boş liste `none`; diğer etiketler ayrı grup |

EMA21/VWAP uzaklığı `(entryPrice − reference) / reference × 100` formülünü kullanır; referansın karar zamanından sonra olması reddedilir. ATR oranı `ATR / entryPrice × 100`dır. Breadth 0–1 kesriyse yüzdeye çevrilir.

## Gruplama ve istatistik

1/4/24 saat ufukları; accepted, marketRisk, diğer reject/skip; strategy ve collection period ayrı gruplanır. Overall grup experiment + scan + symbol ile tekil yapılır; çelişkili strateji/feature değerleri bir gruba zorla atanmaz.

Her grupta toplam, due, valid, missing, invalid/conflict, metric missing/conflict, `n`, due coverage, gross mean/median/min/max ve positive/negative/neutral oranları vardır. `n`, metric ve gross geçerli çiftlerin sayısıdır; 30 altındaki `n` `insufficientSample: true` işaretini üretir. Pattern/factors çok-etiketli olduğundan bu gruplarda observation ve unique candidate sayısı ayrıca gösterilir.

Göstergeler korele olabilir. Bu istatistikler nedensellik, gelecek performansı veya kazanma olasılığı değildir. Gross hareket gerçekleşmiş net P&L değildir. Net P&L B1 geçerlilik kurallarından ayrı, trade ID ile tekilleştirilir; shared/multi trade'ler stratejiye key sırasıyla atanmaz ve ayrı `sharedMulti` grubunda raporlanır.
