/* Estimate the normal illumination identified by a player, on the decoded photo. */
(function (root) {
  'use strict';

  const linear = Float64Array.from({ length: 256 }, (_, i) => {
    const s = i / 255;
    return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
  });
  const gray = (r, g, b) => {
    const y = .2126 * linear[r] + .7152 * linear[g] + .0722 * linear[b];
    return 255 * (y <= .0031308 ? 12.92 * y : 1.055 * y ** (1 / 2.4) - .055);
  };
  const median = list => {
    list.sort((a,b) => a-b);
    const mid = list.length >> 1;
    return list.length % 2 ? list[mid] : (list[mid-1] + list[mid]) / 2;
  };
  const read = (m,p) => m?.get ? m.get(p) : m?.[p] || 0;

  function sample(data, W, H, weights, x, y, protection) {
    x = Math.floor(x); y = Math.floor(y);
    const p = y * W + x;
    if (!(x >= 0 && y >= 0 && x < W && y < H) || !read(weights,p))
      return { error: '这里在选区外，请点当前装甲的漆面。' };
    if (read(protection,p)) return { error: '这里是保护部位，请点旁边的漆面。' };
    const usable = q => read(weights,q) >= 232 && !read(protection,q) && data[4*q+3] >= 245;
    const insufficient = { error: '这里可用的均匀漆面太小，请避开软边、贴纸和刻线再点。' };
    if (!usable(p)) return insufficient;
    const radius = 4, candidates = [], central = [];
    for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
      if (dx*dx + dy*dy > radius*radius || x+dx < 0 || x+dx >= W || y+dy < 0 || y+dy >= H) continue;
      const q = p + dy*W + dx;
      if (!usable(q)) continue;
      candidates.push(q);
      if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) central.push(q);
    }
    if (central.length < 6) return insufficient;
    const rgb = [0,1,2].map(c => median(central.map(q => data[q*4+c])));
    // A median seed tolerates an isolated JPEG artifact. Require the same surface
    // to occupy most of a small disc, with support on both sides of both axes.
    const eligible = new Set(candidates.filter(q => rgb.every((value,c) => Math.abs(data[q*4+c]-value) <= 8+.045*value)));
    // Similar paint can reappear beyond a thin seam. Walk only the continuous
    // island under the pointer; for a single noisy center use its closest inlier.
    const distance = q => (q%W-x)**2 + (Math.floor(q/W)-y)**2;
    const seed = central.filter(q=>eligible.has(q)).sort((a,b)=>distance(a)-distance(b))[0];
    if (seed === undefined) return insufficient;
    const pixels = [seed];
    eligible.delete(seed);
    for (let i=0; i<pixels.length; i++) {
      const q=pixels[i];
      for (const next of [q-W,q+W,q-1,q+1]) {
        if (Math.abs(next%W-q%W)<=1 && eligible.delete(next)) pixels.push(next);
      }
    }
    if (pixels.length < 32 || ![-1,1].every(sign => pixels.some(q => (q%W-x)*sign >= 2) &&
        pixels.some(q => (Math.floor(q/W)-y)*sign >= 2))) return insufficient;
    const value = median(pixels.map(q => gray(data[4*q],data[4*q+1],data[4*q+2])));
    if (value <= 0 || value >= 254.99) return { error: '这片漆面已完全剪白或压黑，请选仍有明暗信息的位置。' };
    // Opposing flanks distinguish a stripe or trough from a bright/dark *broad*
    // face. Ignore evidence outside the editable material, including the backdrop.
    const flank = (dx,dy) => {
      const levels=[];
      for (const distance of [7,9,11]) {
        const xx=x+Math.round(dx*distance), yy=y+Math.round(dy*distance);
        if (xx<0 || yy<0 || xx>=W || yy>=H) continue;
        const q=yy*W+xx;
        if (usable(q)) levels.push(gray(data[4*q],data[4*q+1],data[4*q+2]));
      }
      return levels.length >= 2 ? median(levels)-value : 0;
    };
    for (const [dx,dy] of [[1,0],[0,1],[.707,.707],[.707,-.707]]) {
      const a=flank(dx,dy), b=flank(-dx,-dy);
      if (Math.min(a,b)>25 || Math.max(a,b)<-25)
        return { error: '落点像窄亮带或暗槽，请点旁边光照均匀的大面。' };
    }
    const encoded = Math.max(1,Math.round(value*256));
    return { anchor: {x, y, radius, pixels, count:pixels.length, gray:encoded/256, encoded} };
  }
  const api = {sample};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PhotoPaintLightAnchor = api;
})(globalThis);
