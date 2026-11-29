// 2D lane & grid tactical board: pixel <-> (row, col) mapping, placement constraints,
// row-based spatial targeting queries, and 2.5D painter's-algorithm depth sorting.
// Extracted from Plants vs. Zombies (I, Zombie Endless).

export class LaneGrid2D {
  constructor({
    rows = 5,
    cols = 9,
    originX = 120,
    originY = 96,
    cellW = 84,
    cellH = 98,
    minPlaceCol = 0,
    maxPlaceCol = cols - 1,
  } = {}) {
    this.rows = rows;
    this.cols = cols;
    this.originX = originX;
    this.originY = originY;
    this.cellW = cellW;
    this.cellH = cellH;
    this.minPlaceCol = minPlaceCol;
    this.maxPlaceCol = maxPlaceCol;
  }

  get width() {
    return this.cols * this.cellW;
  }

  get height() {
    return this.rows * this.cellH;
  }

  inBounds(row, col) {
    return row >= 0 && row < this.rows && col >= 0 && col < this.cols;
  }

  canPlaceAt(row, col) {
    return this.inBounds(row, col) && col >= this.minPlaceCol && col <= this.maxPlaceCol;
  }

  /** Converts pixel `(x, y)` into `{ row, col }` or `null` if outside the board. */
  cellAt(x, y) {
    const col = Math.floor((x - this.originX) / this.cellW);
    const row = Math.floor((y - this.originY) / this.cellH);
    if (!this.inBounds(row, col)) return null;
    return { row, col };
  }

  /** Returns the pixel center `{ x, y }` of cell `(row, col)`. */
  cellCenter(row, col) {
    return {
      x: this.originX + (col + 0.5) * this.cellW,
      y: this.originY + (row + 0.5) * this.cellH,
    };
  }

  /** Returns the ground/feet anchor Y of a lane row. */
  laneFeetY(row, feetRatio = 0.86) {
    return this.originY + (row + feetRatio) * this.cellH;
  }

  /** Returns all alive entities in `row` within `[minX, maxX]`. */
  entitiesInRow(entities, row, minX = -Infinity, maxX = Infinity, predicate = null) {
    const out = [];
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (!e || e.dead || e.row !== row) continue;
      if (e.x < minX || e.x > maxX) continue;
      if (predicate && !predicate(e)) continue;
      out.push(e);
    }
    return out;
  }

  /** Finds the nearest entity ahead of `x` in `row` along `dir` (`1` right, `-1` left). */
  nearestAhead(entities, row, x, { dir = 1, maxRange = Infinity, predicate = null } = {}) {
    let best = null;
    let bestDist = maxRange;
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (!e || e.dead || e.row !== row) continue;
      if (predicate && !predicate(e)) continue;
      const d = (e.x - x) * dir;
      if (d >= 0 && d < bestDist) {
        bestDist = d;
        best = e;
      }
    }
    return best;
  }

  /** Finds all entities within Euclidean radius `r` (optionally constrained to `maxRowDelta`). */
  entitiesInRadius(entities, x, y, r, { row = null, maxRowDelta = Infinity, predicate = null } = {}) {
    const r2 = r * r;
    const out = [];
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (!e || e.dead) continue;
      if (row != null && Math.abs((e.row ?? 0) - row) > maxRowDelta) continue;
      const dx = e.x - x;
      const dy = (e.y ?? this.laneFeetY(e.row ?? 0)) - y;
      if (dx * dx + dy * dy <= r2 && (!predicate || predicate(e))) out.push(e);
    }
    return out;
  }

  /** Sorts mixed lane entities for authentic 2.5D painter's-algorithm occlusion (row first, then y, then zBias). */
  sortByLaneDepth(entities) {
    return entities.slice().sort((a, b) => {
      const dr = (a.row ?? 0) - (b.row ?? 0);
      if (dr !== 0) return dr;
      const dy = (a.y ?? 0) - (b.y ?? 0);
      if (Math.abs(dy) > 0.5) return dy;
      return (a.zBias ?? 0) - (b.zBias ?? 0);
    });
  }
}
