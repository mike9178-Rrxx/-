/* Keep the outside of a photo selection brush on a supported image edge. */
(function (global) {
  'use strict';

  function segment(options, from, to, direction) {
    const { data, width, height, radius, selection, erase } = options;
    if (!data || radius <= 0) return null;
    const findEdge = global.ColorRangeRecolor.findContourEdge;
    if (!findEdge) return null;

    const length = direction && Math.hypot(direction.x, direction.y);
    // A click has no tangent yet. Use the same contour finder in a few
    // orientations so the first footprint cannot leave an unsnapped notch.
    const normals = length ? [[-direction.y / length, direction.x / length]] :
      [[1, 0], [0, 1], [Math.SQRT1_2, Math.SQRT1_2], [-Math.SQRT1_2, Math.SQRT1_2]];
    const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / 2.5));
    const hits = new Array(steps + 1);
    let expansion = 0, mark = null;

    function at(x, y) {
      return x >= 0 && y >= 0 && x < width && y < height ? selection(Math.floor(y)*width+Math.floor(x)) : 0;
    }
    function rim(x, y, nx, ny) {
      const edge = findEdge(data, width, height, x + nx*radius - .5, y + ny*radius - .5, nx, ny, radius);
      if (!edge) return null;
      const distance = radius + edge.offset;
      if (distance < 0 || distance > 2 * radius) return null;
      const ex = edge.x + .5, ey = edge.y + .5;
      const inside = at(ex-2*nx, ey-2*ny), outside = at(ex+2*nx, ey+2*ny);
      if (erase ? inside < 32 && outside < 32 : inside > 223 && outside > 223) return null;
      return { nx, ny, distance, x: ex, y: ey, strength: edge.strength,
        score: Math.abs(edge.offset) - Math.min(.75, edge.strength / 180) };
    }
    const caps = [];
    for (let i = 0; i <= steps; i++) {
      const x = from.x+(to.x-from.x)*i/steps, y = from.y+(to.y-from.y)*i/steps;
      const candidates = [];
      for (const [nx, ny] of normals) {
        const positive = rim(x, y, nx, ny), negative = rim(x, y, -nx, -ny);
        // Two equally plausible opposite rims suggest a narrow feature.
        if (positive && negative && Math.abs(positive.score-negative.score) < 1.25) continue;
        const hit = positive && (!negative || positive.score < negative.score) ? positive : negative;
        if (hit) candidates.push(hit);
      }
      candidates.sort((a,b)=>a.score-b.score);
      let best = candidates[0];
      if (!length) {
        const rimX = candidates.find(c => c.ny === 0 && c.distance < radius);
        const rimY = candidates.find(c => c.nx === 0 && c.distance < radius);
        // Check whether both hits are the same diagonal edge, or two
        // distinct sides of a corner that the initial tap must respect.
        if (rimX && rimY && !findEdge(data, width, height,
          (rimX.x+rimY.x)/2-.5, (rimX.y+rimY.y)/2-.5, rimX.nx, rimY.ny, 1)) {
          best = rimX;
          if (!caps.length) caps.push(rimY);
        }
      }
      if (best) {
        hits[i] = best;
        expansion = Math.max(expansion, best.distance - radius);
        mark = best;
      }
    }
    if (length) {
      const tx=direction.x/length, ty=direction.y/length;
      const front = rim(to.x, to.y, tx, ty), back = rim(from.x, from.y, -tx, -ty);
      // At a corner, the leading/trailing cap can reach the second boundary.
      // A cap may clip this overlap but never stretch the stroke along its path.
      for (const hit of [front, back]) if (hit && hit.distance < radius && hit.strength >= 26) caps.push(hit);
    }
    if (!mark && !caps.length) return null;

    function boundaryMargin(t, sx, sy, distance) {
      const u = t * steps, lo = Math.min(steps - 1, Math.floor(u)), mix = u - lo;
      const a = hits[lo], b = hits[lo + 1], chosen = mix < .5 ? a : b;
      let capMargin = Infinity;
      if (caps.length) {
        const x = from.x+(to.x-from.x)*t + sx, y = from.y+(to.y-from.y)*t + sy;
        for (const cap of caps) capMargin = Math.min(capMargin, cap.nx*(cap.x-x) + cap.ny*(cap.y-y));
      }
      const standard = radius - distance;
      if (!chosen) return Math.min(standard, capMargin);
      const support = a && b && a.nx*b.nx+a.ny*b.ny > .9 ? a.distance + mix*(b.distance - a.distance) : chosen.distance;
      const outward = chosen.nx*sx+chosen.ny*sy;
      // Only expand toward the boundary. A line closer than the nominal
      // rim clips the footprint even if the cursor already overlaps it.
      if (outward <= 0 && support > 0) return Math.min(standard, capMargin);
      const taper = Math.min(1, Math.max(0, (outward / Math.max(.5, distance) - .65) / .35));
      return Math.min(standard + Math.max(0, support-radius)*taper, support-outward, capMargin);
    }
    boundaryMargin.expansion = expansion;
    boundaryMargin.mark = hits[steps] || caps[0] || null;
    return boundaryMargin;
  }

  global.PhotoEdgeBrush = { segment };
})(typeof window !== 'undefined' ? window : globalThis);
