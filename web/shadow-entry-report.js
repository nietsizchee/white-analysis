// UI report module for the fast paper ENTRY shadow experiment.
// Displays: 5m scan count, coverage, errors, shadow decisions, hourly comparison.
// TRIGGERS NO real or existing virtual buys. Read-only display only.

const SHADOW_DISCLAIMER =
  "GÖLGE SİMÜLASYON — Gerçek emir değildir. Browser kaynaklı veriler sunucu tarafından doğrulanmamıştır.";

function formatTime(ts) {
  if (!ts) return "—";
  return new Date(ts).toLocaleString("tr-TR", { timeZone: "Europe/Istanbul" });
}

function formatNumber(n, digits = 2) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return n.toLocaleString("tr-TR", { maximumFractionDigits: digits });
}

function statusBadge(status) {
  const colors = {
    ok: "#16a34a",
    shadow_buy: "#2563eb",
    rejected: "#dc2626",
    skipped: "#6b7280",
    degraded: "#d97706",
    failed: "#dc2626",
    health_invalid: "#dc2626",
    unverified_profile: "#d97706",
  };
  const color = colors[status] ?? "#6b7280";
  return `<span style="display:inline-block;padding:2px 8px;border-radius:4px;background:${color};color:#fff;font-size:11px;font-weight:600;">${status}</span>`;
}

function verificationBadge(serverQuoteVerified, browserSimulation) {
  if (serverQuoteVerified) {
    return `<span style="color:#16a34a;font-size:11px;">✓ Sunucu doğrulandı</span>`;
  }
  if (browserSimulation) {
    return `<span style="color:#d97706;font-size:11px;">⚠ Browser simülasyonu (doğrulanmadı)</span>`;
  }
  return `<span style="color:#6b7280;font-size:11px;">— Bilinmiyor</span>`;
}

// ---------------------------------------------------------------------------
// Render shadow report into a DOM element
// ---------------------------------------------------------------------------

function renderShadowReport(container, report) {
  if (!container) return;
  if (!report) {
    container.innerHTML = `<p style="color:#6b7280;">Rapor verisi yok.</p>`;
    return;
  }

  const s = report.summary ?? {};
  const state = report.state;

  container.innerHTML = `
    <div style="font-family:system-ui,sans-serif;max-width:900px;margin:0 auto;padding:16px;">
      <h2 style="margin:0 0 8px;">Hızlı Alış Gölge Deneyi</h2>
      <p style="color:#6b7280;font-size:12px;margin:0 0 16px;">${SHADOW_DISCLAIMER}</p>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;margin-bottom:20px;">
        <div style="padding:12px;border:1px solid #e5e7eb;border-radius:8px;">
          <div style="font-size:11px;color:#6b7280;">Toplam Tarama</div>
          <div style="font-size:24px;font-weight:700;">${s.totalRuns ?? 0}</div>
        </div>
        <div style="padding:12px;border:1px solid #e5e7eb;border-radius:8px;">
          <div style="font-size:11px;color:#6b7280;">Gölge Alım</div>
          <div style="font-size:24px;font-weight:700;color:#2563eb;">${s.totalBuys ?? 0}</div>
        </div>
        <div style="padding:12px;border:1px solid #e5e7eb;border-radius:8px;">
          <div style="font-size:11px;color:#6b7280;">Reddedilen</div>
          <div style="font-size:24px;font-weight:700;color:#dc2626;">${s.totalRejected ?? 0}</div>
        </div>
        <div style="padding:12px;border:1px solid #e5e7eb;border-radius:8px;">
          <div style="font-size:11px;color:#6b7280;">Veri Boşlukları</div>
          <div style="font-size:24px;font-weight:700;color:#d97706;">${s.totalGaps ?? 0}</div>
        </div>
      </div>

      ${state ? `
      <div style="padding:12px;background:#f9fafb;border-radius:8px;margin-bottom:20px;">
        <strong>Durum:</strong> Nakit ${formatNumber(state.cash)} USDT ·
        Gerçekleşen ${formatNumber(state.realized)} USDT ·
        Değerlendirme ${state.evaluations} ·
        Son Çalışma ${formatTime(state.lastRunAt)}
      </div>` : `<p style="color:#d97706;">Henüz shadow state yok.</p>`}

      <h3 style="margin:0 0 8px;">Son Çalışmalar (5m taramaları)</h3>
      <table style="width:100%;border-collapse:collapse;font-size:12px;margin-bottom:20px;">
        <thead>
          <tr style="background:#f3f4f6;">
            <th style="padding:8px;text-align:left;">Zaman</th>
            <th style="padding:8px;text-align:left;">Durum</th>
            <th style="padding:8px;text-align:right;">Alım</th>
            <th style="padding:8px;text-align:right;">Red</th>
            <th style="padding:8px;text-align:right;">Boşluk</th>
            <th style="padding:8px;text-align:left;">Kaynak</th>
          </tr>
        </thead>
        <tbody>
          ${(report.recentRuns ?? []).map(r => `
            <tr style="border-bottom:1px solid #e5e7eb;">
              <td style="padding:8px;">${formatTime(r.startedAt)}</td>
              <td style="padding:8px;">${statusBadge(r.status)}</td>
              <td style="padding:8px;text-align:right;">${r.buys}</td>
              <td style="padding:8px;text-align:right;">${r.rejected}</td>
              <td style="padding:8px;text-align:right;">${r.gaps}</td>
              <td style="padding:8px;">${verificationBadge(r.serverQuoteVerified, r.browserSimulation)}</td>
            </tr>
          `).join("") || `<tr><td colspan="6" style="padding:8px;color:#6b7280;">Çalışma kaydı yok.</td></tr>`}
        </tbody>
      </table>

      <h3 style="margin:0 0 8px;">Son Gölge Kararları</h3>
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead>
          <tr style="background:#f3f4f6;">
            <th style="padding:8px;text-align:left;">Sembol</th>
            <th style="padding:8px;text-align:left;">Yön</th>
            <th style="padding:8px;text-align:left;">Karar</th>
            <th style="padding:8px;text-align:left;">Neden</th>
            <th style="padding:8px;text-align:left;">Zaman</th>
            <th style="padding:8px;text-align:left;">Doğrulama</th>
          </tr>
        </thead>
        <tbody>
          ${(report.recentSignals ?? []).map(sig => `
            <tr style="border-bottom:1px solid #e5e7eb;">
              <td style="padding:8px;font-weight:600;">${sig.symbol}</td>
              <td style="padding:8px;">${sig.side}</td>
              <td style="padding:8px;">${statusBadge(sig.status)}</td>
              <td style="padding:8px;color:#6b7280;">${sig.reason ?? "—"}</td>
              <td style="padding:8px;">${formatTime(sig.signalAt)}</td>
              <td style="padding:8px;">${verificationBadge(sig.serverQuoteVerified, sig.browserSimulation)}</td>
            </tr>
          `).join("") || `<tr><td colspan="6" style="padding:8px;color:#6b7280;">Sinyal kaydı yok.</td></tr>`}
        </tbody>
      </table>

      <p style="margin-top:20px;font-size:11px;color:#9ca3af;">
        Rapor ${formatTime(report.generatedAt)} · Deney: ${report.experimentId}
      </p>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Browser automation warning banner
// ---------------------------------------------------------------------------

function renderAutomationWarning(container, { visible, online }) {
  if (!container) return;
  if (visible && online) {
    container.innerHTML = "";
    container.style.display = "none";
    return;
  }
  container.style.display = "block";
  const reasons = [];
  if (!visible) reasons.push("sekme arka planda");
  if (!online) reasons.push("çevrimdışı");
  container.innerHTML = `
    <div style="padding:12px;background:#fef3c7;border:1px solid #f59e0b;border-radius:8px;margin-bottom:16px;">
      <strong style="color:#92400e;">⚠ Otomasyon Durduruldu</strong>
      <p style="margin:4px 0 0;font-size:12px;color:#92400e;">
        ${reasons.join(", ")} nedeniyle 5m gölge taraması çalışmıyor.
        Otomasyon yalnız signed-in browser aktifken çalışır; 24/7 garantisi yoktur.
      </p>
    </div>
  `;
}

export {
  renderShadowReport,
  renderAutomationWarning,
  SHADOW_DISCLAIMER,
  formatTime,
  formatNumber,
};
