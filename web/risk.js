"use strict";

const PortfolioRisk = (() => {
  const capital = 100;
  const day = time => Math.floor((time + 10800000) / 86400000);

  function returns(rows) {
    const prices = rows.slice(-49).map(row => Number(row[4]));
    return prices.slice(1).map((price, i) => Math.log(price / prices[i]));
  }

  function correlated(a, b) {
    if (!a || !b || a.length !== 48 || b.length !== 48) return true;
    const mean = values => values.reduce((sum, v) => sum + v, 0) / values.length;
    const x = mean(a), y = mean(b);
    let xx = 0, yy = 0, xy = 0;
    for (let i = 0; i < a.length; i++) {
      xx += (a[i] - x) ** 2;
      yy += (b[i] - y) ** 2;
      xy += (a[i] - x) * (b[i] - y);
    }
    const correlation = xy / Math.sqrt(xx * yy);
    return !Number.isFinite(correlation) || correlation >= .8;
  }

  function budget(signal, available, holdings, candidate) {
    if (holdings.length >= 5 || !(signal.price > 0 && signal.atr > 0) || !Number.isFinite(available)) return 0;
    let remaining = 3;
    for (const item of holdings) {
      if (!item.basis || !item.atr || correlated(item.changes, candidate)) return 0;
      remaining -= (2 * item.atr + .003 * item.basis) * item.amount;
    }
    const fraction = 2 * signal.atr / signal.price + .003;
    const spend = Math.min(20, Math.min(.8, remaining) / fraction, available / 1.002);
    return spend >= 5 ? Math.floor(spend * 100) / 100 : 0;
  }

  function session(previous, time, equity) {
    const id = day(time);
    const opening = previous?.id === id ? previous.opening : equity;
    const locked = (previous?.id === id && previous.locked) || equity <= opening * .97;
    return { id, opening, locked: Boolean(locked) };
  }

  return { day, capital, budget, returns, correlated, session };
})();
if (typeof module !== "undefined") module.exports = PortfolioRisk;
