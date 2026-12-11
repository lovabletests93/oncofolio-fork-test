const palettes = {
  spatial: ['#78dab1', '#487d78', '#d2bd85'], scatter: ['#bd9ee4', '#8265a4', '#ccb8eb'],
  forest: ['#a3b6ff', '#586cab', '#b0baf4'], heatmap: ['#efad7d', '#a85f65', '#fac8a1'],
  curve: ['#93b7f5', '#47698e', '#e7aa7a'], bars: ['#ddba83', '#876352', '#f3dbb7'],
  network: ['#cfb482', '#7fe0bf', '#819baf'],
};

export function figureMode({ synthetic, figure }, preview = false) {
  if (!figure) return null;
  if (synthetic && preview && figure.style === 'spatial') return 'tissue';
  if (figure.measurements?.length) return 'data';
  return synthetic ? 'schematic' : null;
}

export function measurementAxis(measurements) {
  const lower = Math.min(0, ...measurements.map(point => point.lower));
  const upper = Math.max(0, ...measurements.map(point => point.upper));
  const extent = Math.max(-lower, upper) || 1;
  const first = lower / extent;
  const last = upper / extent;
  const span = last - first || 1;
  const start = first - span * .12;
  const end = last + span * .13;
  const positions = lower === upper ? [0] : Array.from({ length: 5 }, (_, i) => Math.min(last, first + (last - first) * i / 4));
  const uniqueTicks = new Map(positions.map(position => [position * extent, position]));
  const ticks = [...uniqueTicks].map(([value, position]) => {
    const magnitude = Math.abs(value);
    const label = magnitude >= 10000 || (magnitude > 0 && magnitude < .01) ? value.toExponential(1) : Number(value.toPrecision(3)).toString();
    return { position: (position - start) / (end - start), label };
  });
  return { ticks, project: value => (value / extent - start) / (end - start) };
}

function randomSequence(seed) {
  return () => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function line(ctx, x1, y1, x2, y2, color, width = 1) {
  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function dot(ctx, x, y, radius, color) {
  ctx.beginPath();
  ctx.fillStyle = color;
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}

function grid(ctx, width, height, step = 32) {
  for (let x = step / 2; x < width; x += step) line(ctx, x, 0, x, height, '#a3bec018');
  for (let y = step / 2; y < height; y += step) line(ctx, 0, y, width, y, '#a3bec018');
}

function tissue(ctx, width, height, palette) {
  const random = randomSequence(4115);
  grid(ctx, width, height, 31);
  const centerX = width * .51;
  const centerY = height * .48;
  const count = 9700;
  const clusters = [[-.60,-.04,.34,.48],[-.44,.32,.44,.28],[-.11,.25,.58,.34],[.24,.02,.58,.42],[.55,-.25,.36,.25],[.47,.38,.31,.25],[-.21,-.37,.28,.24]];
  const spanX = width * .49;
  const spanY = height * .7;
  for (let i = 0; i < count; i++) {
    const group = i % clusters.length;
    const [cx, cy, dx, dy] = clusters[group];
    const angle = random() * Math.PI * 2;
    const spread = Math.sqrt(random()) * (.72 + .28 * Math.sin(angle * 5 + group));
    const xx = cx + Math.cos(angle) * spread * dx;
    const yy = cy + Math.sin(angle) * spread * dy + .10 * Math.sin(xx * 7);
    const distance = Math.sin(xx * 17 + yy * 10) + Math.cos(yy * 24 - xx * 8);
    const chroma = group === 4 || (group === 3 && random() > .83) ? palette[2] : distance > .15 ? palette[0] : palette[1];
    const alpha = .12 + .58 * Math.pow(random(), 3);
    ctx.globalAlpha = alpha * (distance < -1.32 ? .23 : 1);
    dot(ctx, centerX + xx * spanX, centerY + yy * spanY, .32 + random() ** 3 * 1.15, chroma);
  }
  ctx.globalAlpha = 1;
  const cx = centerX + spanX * .23;
  const cy = centerY + spanY * -.11;
  ctx.beginPath();
  ctx.strokeStyle = '#bfefcd98';
  ctx.lineWidth = .85;
  ctx.setLineDash([4, 5]);
  ctx.arc(cx, cy, 21, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  line(ctx, cx - 6, cy, cx + 6, cy, '#d2f3dd99', .8);
  line(ctx, cx, cy - 6, cx, cy + 6, '#d2f3dd99', .8);
}

function relationshipMap(ctx, width, height, palette) {
  grid(ctx, width, height);
  const positions = [[.2,.65],[.28,.34],[.43,.57],[.52,.23],[.59,.48],[.72,.69],[.79,.31],[.46,.78],[.66,.25]];
  const pairs = [[0,1],[0,2],[0,7],[1,2],[1,3],[2,4],[2,7],[3,4],[3,8],[4,5],[4,6],[4,8],[4,7],[5,7],[5,6],[6,8]];
  for (const [a,b] of pairs) line(ctx, positions[a][0]*width, positions[a][1]*height, positions[b][0]*width, positions[b][1]*height, '#8fc0ac5f');
  positions.forEach(([x,y], i) => {
    const color = palette[i % palette.length];
    dot(ctx, x*width, y*height, i === 4 ? 12 : 7, `${color}31`);
    dot(ctx, x*width, y*height, i === 4 ? 5 : 2.8, color);
  });
}

function plot(ctx, width, height, measurements, style, palette) {
  const mono = 'ui-monospace, monospace';
  const top = 23;
  const bottom = height - 33;
  const horizontal = style === 'forest';
  const labels = measurements.length > 6 ? 8 : 10;
  const axis = measurementAxis(measurements);
  ctx.font = `${labels}px ${mono}`;
  const tickLabelWidth = Math.max(...axis.ticks.map(tick => ctx.measureText(tick.label).width));
  const left = horizontal ? Math.min(width * .32, 127) : Math.max(37, tickLabelWidth + 12);
  const right = width - 19;
  const tickX = v => left + v * (right - left);
  const tickY = v => bottom - v * (bottom - top);
  const x = v => tickX(axis.project(v));
  const y = v => tickY(axis.project(v));
  ctx.textAlign = horizontal ? 'center' : 'right';
  for (const { position, label } of axis.ticks) {
    if (horizontal) line(ctx,tickX(position),top,tickX(position),bottom,'#b1c6e025');
    else line(ctx,left,tickY(position),right,tickY(position),'#b1c6e025');
    ctx.fillStyle = '#9daebd';
    if (horizontal) ctx.fillText(label, tickX(position), bottom+15);
    else ctx.fillText(label, left-7, tickY(position)+3);
  }
  ctx.setLineDash([4,4]);
  if (horizontal) line(ctx,x(0),top,x(0),bottom,'#b5c3cc85');
  else line(ctx,left,y(0),right,y(0),'#b5c3cc85');
  ctx.setLineDash([]);
  const step = (right-left)/measurements.length;
  const centers = measurements.map((p,i) => [left+step*(i+.5), y(p.value)]);
  if (style === 'curve') {
    for (let i=1;i<centers.length;i++) line(ctx, ...centers[i-1], ...centers[i], palette[0], 1.5);
  }
  measurements.forEach((p,i) => {
    const color = palette[i % palette.length];
    ctx.fillStyle = '#c9d2d7';
    if (horizontal) {
      const pos = top+(bottom-top)*(i+.5)/measurements.length;
      ctx.textAlign = 'right';
      ctx.fillText(p.label.slice(0,19),left-9,pos+3);
      line(ctx,x(p.lower),pos,x(p.upper),pos,color,1.3);
      line(ctx,x(p.lower),pos-4,x(p.lower),pos+4,color);
      line(ctx,x(p.upper),pos-4,x(p.upper),pos+4,color);
      dot(ctx,x(p.value),pos,3.8,color);
      return;
    }
    const [px,py] = centers[i];
    ctx.textAlign='center';
    ctx.fillText(p.label.slice(0, Math.max(4, Math.floor(step/6))),px,bottom+15);
    if (style === 'bars' || style === 'heatmap') {
      const thickness = Math.min(34, step*.56);
      ctx.fillStyle = `${color}63`;
      ctx.fillRect(px-thickness/2, Math.min(py,y(0)),thickness,Math.max(1,Math.abs(y(0)-py)));
    }
    line(ctx,px,y(p.lower),px,y(p.upper),color,1.2);
    line(ctx,px-4,y(p.lower),px+4,y(p.lower),color);
    line(ctx,px-4,y(p.upper),px+4,y(p.upper),color);
    dot(ctx,px,py,3.6,color);
  });
}

const figures = new WeakMap();
let observer;

function paint(canvas, figure) {
  if (!figure) return;
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const palette = palettes[figure.style] ?? palettes.network;
  const backdrop = ctx.createLinearGradient(0, 0, width, height);
  backdrop.addColorStop(0, '#142126');
  backdrop.addColorStop(.59, figure.style === 'spatial' ? '#122629' : '#1b2731');
  backdrop.addColorStop(1, '#10181e');
  ctx.fillStyle = backdrop;
  ctx.fillRect(0,0,width,height);
  if (figure.mode === 'tissue') tissue(ctx,width,height,palette);
  else if (figure.mode === 'data') plot(ctx,width,height,figure.measurements,figure.style === 'spatial' ? 'forest' : figure.style,palette);
  else if (figure.mode === 'schematic') relationshipMap(ctx,width,height,palette);
}

export function attachFigure(canvas, figure) {
  figures.set(canvas, figure);
  observer ??= new ResizeObserver(items => items.forEach(item => paint(item.target, figures.get(item.target))));
  observer.observe(canvas);
  paint(canvas, figure);
}

export function releaseFigures(container) {
  container.querySelectorAll('canvas').forEach(canvas => observer?.unobserve(canvas));
}
