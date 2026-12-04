'use strict';

/**
 * Vergleicht zwei Listen und liefert Paare in Dokumentreihenfolge:
 * { type: 'equal' | 'changed' | 'onlyA' | 'onlyB', a: Index, b: Index }
 */
class SequenceDiff {
  constructor(maxEdits = 3000) { this.maxEdits = maxEdits; }

  /**
   * keysA/keysB: Vergleichsschlüssel; similarity(i, j) liefert 0…1 und entscheidet,
   * ob zwei abweichende Einträge als „geändert“ gepaart werden.
   */
  compare(keysA, keysB, similarity) {
    this.a = keysA; this.b = keysB;
    const ops = [];
    this.walk(0, keysA.length, 0, keysB.length, ops);

    // Zusammenhängende Abweichungsblöcke paaren
    const result = [];
    let onlyA = [], onlyB = [];
    const flush = () => { result.push(...this.pair(onlyA, onlyB, similarity)); onlyA = []; onlyB = []; };
    for (const op of ops) {
      if (op.type === 'onlyA') onlyA.push(op.a);
      else if (op.type === 'onlyB') onlyB.push(op.b);
      else { flush(); result.push(op); }
    }
    flush();
    return result;
  }

  walk(a0, a1, b0, b1, ops) {
    const tail = [];
    while (a0 < a1 && b0 < b1 && this.a[a0] === this.b[b0]) ops.push({ type: 'equal', a: a0++, b: b0++ });
    while (a0 < a1 && b0 < b1 && this.a[a1 - 1] === this.b[b1 - 1]) tail.push({ type: 'equal', a: --a1, b: --b1 });

    const middle = (a0 < a1 && b0 < b1) ? this.myers(a0, a1, b0, b1) : null;
    if (middle) for (const op of middle) ops.push(op);
    else {
      // Sehr große Abweichungen: an eindeutigen gemeinsamen Einträgen aufteilen
      const anchor = (a0 < a1 && b0 < b1) ? this.findAnchor(a0, a1, b0, b1) : null;
      if (anchor) {
        this.walk(a0, anchor.a, b0, anchor.b, ops);
        ops.push({ type: 'equal', ...anchor });
        this.walk(anchor.a + 1, a1, anchor.b + 1, b1, ops);
      } else {
        for (let i = a0; i < a1; i++) ops.push({ type: 'onlyA', a: i });
        for (let j = b0; j < b1; j++) ops.push({ type: 'onlyB', b: j });
      }
    }
    for (let i = tail.length - 1; i >= 0; i--) ops.push(tail[i]);
  }

  /** Eindeutiger Eintrag, der in beiden Bereichen vorkommt und möglichst mittig liegt. */
  findAnchor(a0, a1, b0, b1) {
    const unique = (list, from, to) => {
      const map = new Map();
      for (let i = from; i < to; i++) map.set(list[i], map.has(list[i]) ? -1 : i);
      return map;
    };
    const inB = unique(this.b, b0, b1);
    let best = null, bestScore = Infinity;
    for (const [key, i] of unique(this.a, a0, a1)) {
      const j = inB.get(key);
      if (i < 0 || j === undefined || j < 0) continue;
      const score = Math.abs((i - a0) / (a1 - a0) - (j - b0) / (b1 - b0)) + Math.abs((i - a0) / (a1 - a0) - 0.5) / 10;
      if (score < bestScore) { best = { a: i, b: j }; bestScore = score; }
    }
    return best;
  }

  /** Myers-Algorithmus; gibt null zurück, wenn die Abweichung zu groß ist. */
  myers(a0, a1, b0, b1) {
    const n = a1 - a0, m = b1 - b0, max = Math.min(n + m, this.maxEdits);
    const offset = max + 1;
    const v = new Int32Array(2 * max + 3);
    const trace = [];
    for (let d = 0; d <= max; d++) {
      trace.push(v.slice(offset - d - 1, offset + d + 2));
      for (let k = -d; k <= d; k += 2) {
        let x = (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) ? v[offset + k + 1] : v[offset + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && this.a[a0 + x] === this.b[b0 + y]) { x++; y++; }
        v[offset + k] = x;
        if (x >= n && y >= m) return this.backtrack(trace, a0, b0, n, m);
      }
    }
    return null;
  }

  backtrack(trace, a0, b0, x, y) {
    const ops = [];
    for (let d = trace.length - 1; d > 0; d--) {
      const v = trace[d], at = k => v[k + d + 1], k = x - y;
      const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
      const prevK = down ? k + 1 : k - 1;
      const prevX = at(prevK), prevY = prevX - prevK;
      while (x > prevX && y > prevY) ops.push({ type: 'equal', a: a0 + --x, b: b0 + --y });
      if (down) ops.push({ type: 'onlyB', b: b0 + --y });
      else ops.push({ type: 'onlyA', a: a0 + --x });
    }
    while (x > 0 && y > 0) ops.push({ type: 'equal', a: a0 + --x, b: b0 + --y });
    return ops.reverse();
  }

  /** Ähnliche Einträge innerhalb eines Blocks einander zuordnen. */
  pair(onlyA, onlyB, similarity) {
    const asA = i => ({ type: 'onlyA', a: i });
    const asB = j => ({ type: 'onlyB', b: j });
    const n = onlyA.length, m = onlyB.length;
    if (!n || !m || !similarity) return [...onlyA.map(asA), ...onlyB.map(asB)];

    // Riesige Blöcke: einfache Zuordnung nach Reihenfolge
    if (n * m > 40000) {
      const out = [];
      for (let i = 0; i < Math.max(n, m); i++) {
        if (i < n && i < m && similarity(onlyA[i], onlyB[i]) >= 0.4) out.push({ type: 'changed', a: onlyA[i], b: onlyB[i] });
        else { if (i < n) out.push(asA(onlyA[i])); if (i < m) out.push(asB(onlyB[i])); }
      }
      return out;
    }

    // Dynamische Programmierung: Summe der Ähnlichkeiten maximieren
    const sim = onlyA.map(i => onlyB.map(j => similarity(i, j)));
    const score = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
    const matches = (i, j) => sim[i][j] >= 0.4 && score[i][j] === score[i + 1][j + 1] + sim[i][j];
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        score[i][j] = Math.max(score[i + 1][j], score[i][j + 1], sim[i][j] >= 0.4 ? score[i + 1][j + 1] + sim[i][j] : 0);
    const out = [];
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && matches(i, j)) out.push({ type: 'changed', a: onlyA[i++], b: onlyB[j++] });
      else if (i < n && (j === m || score[i][j] === score[i + 1][j])) out.push(asA(onlyA[i++]));
      else out.push(asB(onlyB[j++]));
    }
    return out;
  }

  /** Dice-Ähnlichkeit auf Basis von Zeichenpaaren. */
  static textSimilarity(a, b) {
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return 0;
    const pairs = new Map();
    for (let i = 0; i < a.length - 1; i++) { const p = a.substr(i, 2); pairs.set(p, (pairs.get(p) ?? 0) + 1); }
    let hits = 0;
    for (let i = 0; i < b.length - 1; i++) {
      const p = b.substr(i, 2), left = pairs.get(p);
      if (left) { hits++; pairs.set(p, left - 1); }
    }
    return 2 * hits / (a.length + b.length - 2);
  }
}
