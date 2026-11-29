export const money = (cents) => {
  const n = BigInt(cents ?? 0);
  return 'R$ ' + (n / 100n).toLocaleString('pt-BR') + ',' + (n % 100n).toString().padStart(2, '0');
};
function surface(canvas) {
  const w = canvas.clientWidth,
    h = canvas.clientHeight,
    dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const c = canvas.getContext('2d');
  c.scale(dpr, dpr);
  return { w, h, c };
}
const abbreviated = new Intl.NumberFormat('pt-BR', {
  notation: 'compact',
  maximumFractionDigits: 1,
});
export function drawCharts(series, totals, isAdmin) {
  const graph = document.querySelector('#graph');
  if (!graph) return;
  const dark = document.documentElement.dataset.theme === 'dark';
  const textColor = dark ? '#a5b6c9' : '#586e74';
  const lineColor = dark ? '#52ddad' : '#09815e';
  const { w, h, c } = surface(graph),
    left = 53,
    right = w - 9,
    top = 12,
    bottom = h - 25;
  const max = Math.max(100, ...series.map((x) => Number(x.cents)));
  const unit = 10 ** Math.floor(Math.log10(max)),
    ceiling = Math.ceil(max / unit) * unit;
  const x = (i) => left + (i * (right - left)) / Math.max(1, series.length - 1);
  const y = (v) => bottom - ((bottom - top) * v) / ceiling;
  c.font = '12px "Segoe UI",sans-serif';
  c.lineWidth = 1;
  for (let j = 0; j < 4; j++) {
    const v = (ceiling * j) / 3,
      py = y(v);
    c.fillStyle = textColor;
    c.textAlign = 'right';
    c.fillText('R$ ' + abbreviated.format(v / 100), left - 8, py + 3);
    c.strokeStyle = dark ? '#324352' : '#dce6e6';
    c.setLineDash([3, 4]);
    c.beginPath();
    c.moveTo(left, py);
    c.lineTo(right, py);
    c.stroke();
  }
  c.setLineDash([]);
  const points = series.map((day, i) => [x(i), y(Number(day.cents))]);
  c.beginPath();
  c.moveTo(left, bottom);
  for (const [px, py] of points) c.lineTo(px, py);
  c.lineTo(right, bottom);
  c.closePath();
  const fill = c.createLinearGradient(0, top, 0, bottom);
  fill.addColorStop(0, 'rgba(13,153,110,0.24)');
  fill.addColorStop(1, 'rgba(13,153,110,0.025)');
  c.fillStyle = fill;
  c.fill();
  c.beginPath();
  points.forEach(([px, py], i) => (i ? c.lineTo(px, py) : c.moveTo(px, py)));
  c.strokeStyle = lineColor;
  c.lineWidth = 2.7;
  c.lineJoin = 'round';
  c.stroke();
  const marks = Math.min(w < 320 ? 4 : 7, series.length);
  for (let j = 0; j < marks; j++) {
    const i = Math.round((j * (series.length - 1)) / (marks - 1)),
      [px, py] = points[i];
    c.fillStyle = lineColor;
    c.beginPath();
    c.arc(px, py, 3, 0, 2 * Math.PI);
    c.fill();
    c.textAlign = j === marks - 1 ? 'right' : j === 0 ? 'left' : 'center';
    c.fillStyle = textColor;
    c.fillText(series[i].day.slice(8) + '/' + series[i].day.slice(5, 7), px, h - 4);
  }
  const ring = surface(document.querySelector('#ring')),
    r = ring.w / 2 - 8,
    ctx = ring.c;
  ctx.lineWidth = 12;
  ctx.strokeStyle = dark ? '#293e48' : '#e1eae8';
  ctx.beginPath();
  ctx.arc(ring.w / 2, ring.h / 2, r, 0, 2 * Math.PI);
  ctx.stroke();
  const gross = Number(isAdmin ? totals.volume : totals.count);
  if (gross > 0) {
    const segments = isAdmin
      ? [
          [Number(totals.net), '#119271'],
          [Number(totals.fees), '#224c60'],
        ]
      : [
          [Number(totals.paid), '#119271'],
          [Number(totals.pending), '#cd911d'],
          [gross - Number(totals.paid) - Number(totals.pending), '#224c60'],
        ];
    let angle = -Math.PI / 2;
    for (const [amount, color] of segments) {
      const start = angle,
        end = start + (2 * Math.PI * amount) / gross;
      angle = end;
      if (end <= start) continue;
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.arc(ring.w / 2, ring.h / 2, r, start, end);
      ctx.stroke();
    }
  }
  ctx.textAlign = 'center';
  ctx.fillStyle = dark ? '#dcebf2' : '#184453';
  ctx.font = '600 17px "Segoe UI",sans-serif';
  ctx.fillText('Pix', ring.w / 2, ring.h / 2 + 6);
}
