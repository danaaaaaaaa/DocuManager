'use strict';

/** Union-Find: fasst zusammengehörige Einträge zu Gruppen zusammen. */
class UnionFind {
  constructor(size) { this.parent = [...Array(size).keys()]; }
  find(i) {
    while (this.parent[i] !== i) { this.parent[i] = this.parent[this.parent[i]]; i = this.parent[i]; }
    return i;
  }
  union(a, b) { this.parent[this.find(a)] = this.find(b); }
}

/**
 * Findet Duplikate in drei Stufen:
 *  1. bytes   – SHA-256 der Datei ist gleich (Byte-Kopie)
 *  2. text    – Text ist nach Normalisierung gleich, die Datei aber nicht (z. B. neu gespeichert, anderes Format)
 *  3. similar – Textähnlichkeit (Jaccard über Dreiwortfolgen) liegt über der Schwelle
 * Jede Datei gehört höchstens zu einer Gruppe; die Art der Gruppe richtet sich nach der schwächsten Beziehung darin.
 */
class DuplicateFinder {
  static MIN_TEXT = 40;          // kürzere Texte taugen nicht für einen Inhaltsvergleich
  static MAX_SIMILARITY = 400;   // darüber entfällt die Ähnlichkeitsstufe (Rechenzeit)

  constructor(threshold) { this.threshold = threshold; this.cache = new Map(); }

  /** items: Einträge des BatchExtractor. Liefert { groups, notComparable, similarityChecked }. */
  async find(items) {
    const uf = new UnionFind(items.length);

    // Stufe 1: Byte-Kopien
    const firstByHash = new Map();
    const bundle = items.map((item, i) => {
      if (!item.hash) return i;
      if (!firstByHash.has(item.hash)) firstByHash.set(item.hash, i);
      uf.union(i, firstByHash.get(item.hash));
      return firstByHash.get(item.hash);
    });

    // Stufe 2: gleicher Text
    const firstByText = new Map();
    items.forEach((item, i) => {
      if (item.text.length < DuplicateFinder.MIN_TEXT) return;
      if (!firstByText.has(item.text)) firstByText.set(item.text, i);
      uf.union(i, firstByText.get(item.text));
    });

    // Stufe 3: ähnlicher Text (je verschiedenem Text nur ein Vertreter)
    const reps = [...firstByText.values()];
    const similarityChecked = reps.length <= DuplicateFinder.MAX_SIMILARITY;
    if (similarityChecked) await this.groupSimilar(items, reps, uf);

    return {
      groups: this.collect(items, uf, bundle),
      notComparable: items.map((item, i) => item.text.length < DuplicateFinder.MIN_TEXT ? i : -1).filter(i => i >= 0),
      similarityChecked
    };
  }

  async groupSimilar(items, reps, uf) {
    const sets = reps.map(i => this.shingles(items[i].text));
    for (let a = 0; a < reps.length; a++) {
      for (let b = a + 1; b < reps.length; b++) {
        // Der Jaccard-Wert kann höchstens so groß sein wie das Größenverhältnis
        const ratio = Math.min(sets[a].size, sets[b].size) / Math.max(sets[a].size, sets[b].size);
        if (ratio >= this.threshold && this.jaccard(sets[a], sets[b]) >= this.threshold) uf.union(reps[a], reps[b]);
      }
      if (a % 25 === 0) await new Promise(resolve => setTimeout(resolve));   // Oberfläche bedienbar halten
    }
  }

  /** Gruppen mit mindestens zwei Dateien, größte zuerst. */
  collect(items, uf, bundle) {
    const byRoot = new Map();
    items.forEach((_, i) => {
      const root = uf.find(i);
      if (!byRoot.has(root)) byRoot.set(root, []);
      byRoot.get(root).push(i);
    });

    const groups = [];
    for (const members of byRoot.values()) {
      if (members.length < 2) continue;
      // Älteste Datei zuerst: sie ist am ehesten das Original
      members.sort((a, b) => items[a].modified - items[b].modified || items[a].name.localeCompare(items[b].name, 'de'));
      const anchor = items[members[0]];
      const sameBytes = members.every(i => bundle[i] === bundle[members[0]]);
      const sameText = anchor.text.length >= DuplicateFinder.MIN_TEXT && members.every(i => items[i].text === anchor.text);

      // Byte-Kopien innerhalb einer gemischten Gruppe mit Buchstaben kennzeichnen
      const letters = new Map();
      if (!sameBytes)
        for (const i of members)
          if (members.filter(j => bundle[j] === bundle[i]).length > 1 && !letters.has(bundle[i]))
            letters.set(bundle[i], String.fromCharCode(65 + letters.size));

      groups.push({
        kind: sameBytes ? 'bytes' : sameText ? 'text' : 'similar',
        members: members.map(i => ({
          index: i,
          copy: letters.get(bundle[i]) ?? null,
          similarity: sameBytes || items[i].text === anchor.text ? 1 : this.jaccard(this.shingles(anchor.text), this.shingles(items[i].text))
        }))
      });
    }
    return groups.sort((a, b) => b.members.length - a.members.length);
  }

  /** Menge aller Dreiwortfolgen eines Textes. */
  shingles(text) {
    if (this.cache.has(text)) return this.cache.get(text);
    const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
    const set = new Set();
    if (words.length < 3) words.forEach(w => set.add(w));
    else for (let i = 0; i + 3 <= words.length; i++) set.add(words.slice(i, i + 3).join(' '));
    this.cache.set(text, set);
    return set;
  }

  jaccard(a, b) {
    const [small, large] = a.size <= b.size ? [a, b] : [b, a];
    let shared = 0;
    for (const value of small) if (large.has(value)) shared++;
    return shared / (a.size + b.size - shared || 1);
  }
}
