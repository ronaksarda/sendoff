// Plain JavaScript, because the public page runs this file in the browser too.
/** The heights are spread, so that two neighbouring answers do not look alike. */
const height = (level) => (level === 0 ? 0 : 0.35 + (((level * 7) % 13) / 12) * 0.65);

/**
 * A strip like the one of a heart monitor. Each call is one beat, and its height shows which answer it got.
 * The most common answer is the baseline, so a tool that always says the same draws a flat line.
 */
export function stripSvg(levels, label, cls = "") {
  const count = new Map();
  for (const l of levels) count.set(l, (count.get(l) ?? 0) + 1);
  const ranked = [...count].sort((a, b) => b[1] - a[1]).map(([l]) => l);
  const W = 1000;
  const H = 100;
  const step = W / Math.max(1, levels.length);
  const n = (v) => String(Math.round(v * 10) / 10);
  let d = `M0 ${H - 14}`;
  levels.forEach((l, i) => {
    const x = i * step;
    const h = height(ranked.indexOf(l));
    if (h === 0) d += `H${n(x + step)}`;
    else d += `H${n(x + step * 0.3)}L${n(x + step * 0.42)} ${H - 8}L${n(x + step * 0.54)} ${n(H - 14 - h * 78)}L${n(x + step * 0.68)} ${H - 6}L${n(x + step * 0.78)} ${H - 14}H${n(x + step)}`;
  });
  return `<svg class="strip ${cls}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${label}"><path d="${d}"/></svg>`;
}
