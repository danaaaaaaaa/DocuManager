'use strict';

/**
 * Vergleicht zwei Dokumentmodelle. Ergebnis je Bereich:
 * { name, rows: [{ type, locA, locB, a, b, note }], counts: { equal, changed, onlyA, onlyB } }
 */
class DocumentComparer {
  constructor(options) { this.options = options; }

  compare(modelA, modelB) {
    this.notes = [];
    let a = modelA.sections, b = modelB.sections;
    const kinds = sections => sections.some(s => s.type === 'table') ? 'table' : 'text';

    // Tabelle gegen Fließtext: Tabellen in Textzeilen umwandeln
    if (a.length && b.length && kinds(a) !== kinds(b)) {
      this.notes.push('Tabelle und Textdokument werden als Fließtext verglichen. Das ist nur eingeschränkt aussagekräftig.');
      a = this.flatten(a); b = this.flatten(b);
    }

    return this.matchSections(a, b).map(([sa, sb, name]) => {
      const type = (sa ?? sb).type;
      const rows = type === 'table' ? this.compareTables(sa, sb) : this.compareText(sa, sb);
      if (type === 'text') this.markMoved(rows);
      const counts = { equal: 0, changed: 0, onlyA: 0, onlyB: 0 };
      for (const row of rows) counts[row.type]++;
      return { name, type, rows, counts };
    });
  }

  flatten(sections) {
    const lines = sections.flatMap(s => s.type === 'text' ? s.lines : s.rows.map(r => ({
      text: [...r.cells.values()].map(c => c.value).join(' '), loc: `${s.name}, Zeile ${r.number}`
    })));
    return [{ name: 'Gesamttext', type: 'text', lines }];
  }

  /** Bereiche (z. B. Tabellenblätter) nach Namen zuordnen. */
  matchSections(a, b) {
    const rest = [...b];
    const pairs = a.map(sa => {
      const i = rest.findIndex(sb => sb.name === sa.name && sb.type === sa.type);
      return [sa, i >= 0 ? rest.splice(i, 1)[0] : null, sa.name];
    });
    // Genau eine übrige Tabelle auf jeder Seite: umbenanntes Blatt
    const openA = pairs.filter(p => !p[1] && p[0].type === 'table');
    const openB = rest.filter(s => s.type === 'table');
    if (openA.length === 1 && openB.length === 1) {
      openA[0][1] = openB[0];
      openA[0][2] = `${openA[0][0].name} ↔ ${openB[0].name}`;
      this.notes.push(`Blattname weicht ab: „${openA[0][0].name}“ (A) / „${openB[0].name}“ (B).`);
      rest.splice(rest.indexOf(openB[0]), 1);
    }
    // Reihenfolge der Blätter prüfen
    const common = names => names.filter(n => a.some(s => s.name === n) && b.some(s => s.name === n));
    const order = list => common(list.filter(s => s.type === 'table').map(s => s.name)).join('|');
    if (order(a) !== order(b)) this.notes.push('Die Reihenfolge der Tabellenblätter ist unterschiedlich.');
    return [...pairs, ...rest.map(sb => [null, sb, sb.name])];
  }

  normalize(text) {
    let value = text.normalize('NFC');
    if (this.options.ignoreSpace) value = value.replace(/\s+/g, ' ').trim();
    if (this.options.ignoreCase) value = value.toLocaleLowerCase('de-DE');
    return value;
  }

  /* ---------- Text ---------- */

  prepareLines(section) {
    let lines = section?.lines ?? [];
    if (this.options.sentenceMode) lines = this.toSentences(lines);
    // Leerzeilen überspringen, wenn Leerraum ignoriert wird
    return this.options.ignoreSpace ? lines.filter(l => l.text.trim()) : lines;
  }

  /** Zeilen zusammenfügen und an Satzenden trennen, damit der Umbruch keine Rolle spielt. */
  toSentences(lines) {
    const sentences = [];
    let current = '', loc = '';
    for (const line of lines) {
      for (const word of line.text.split(/\s+/).filter(Boolean)) {
        if (!current) loc = line.loc;
        current += (current ? ' ' : '') + word;
        // Satzende, aber nicht nach Zahlen oder Einzelbuchstaben ("1.", "z.")
        if ((/[!?:]$/.test(word) || (/\.$/.test(word) && !/(^|\.)(\d+|\p{L})\.$/u.test(word))) || current.length > 600) {
          sentences.push({ text: current, loc }); current = '';
        }
      }
    }
    if (current) sentences.push({ text: current, loc });
    return sentences;
  }

  compareText(sa, sb) {
    const a = this.prepareLines(sa), b = this.prepareLines(sb);
    const keysA = a.map(l => this.normalize(l.text)), keysB = b.map(l => this.normalize(l.text));
    return new SequenceDiff()
      .compare(keysA, keysB, (i, j) => SequenceDiff.textSimilarity(keysA[i], keysB[j]))
      .map(op => ({
        type: op.type,
        locA: a[op.a]?.loc ?? '', locB: b[op.b]?.loc ?? '',
        a: a[op.a]?.text ?? '', b: b[op.b]?.text ?? '', note: ''
      }));
  }

  /** Zeilen, die nur an anderer Stelle stehen, kennzeichnen (zählen weiterhin als Unterschied). */
  markMoved(rows) {
    const waiting = new Map();
    for (const row of rows.filter(r => r.type === 'onlyB')) {
      const key = this.normalize(row.b);
      if (!waiting.has(key)) waiting.set(key, []);
      waiting.get(key).push(row);
    }
    for (const row of rows.filter(r => r.type === 'onlyA')) {
      const target = waiting.get(this.normalize(row.a))?.shift();
      if (!target) continue;
      row.note = `Verschoben: in B an anderer Stelle (${target.locB || 'ohne Ortsangabe'})`;
      target.note = `Verschoben: in A an anderer Stelle (${row.locA || 'ohne Ortsangabe'})`;
    }
  }

  /* ---------- Tabellen ---------- */

  valuesEqual(x, y) {
    if (x.number !== null && y.number !== null)
      return Math.abs(x.number - y.number) <= this.options.tolerance;
    return this.normalize(x.value) === this.normalize(y.value);
  }

  /** Zeilen zuerst ausrichten (erkennt eingefügte/gelöschte Zeilen), dann Zellen vergleichen. */
  compareTables(sa, sb) {
    const a = sa?.rows ?? [], b = sb?.rows ?? [];
    const key = row => JSON.stringify([...row.cells].map(([c, cell]) => [c, this.normalize(cell.value)]));
    const similarity = (i, j) => {
      const x = a[i].cells, y = b[j].cells;
      const columns = new Set([...x.keys(), ...y.keys()]);
      let same = 0;
      for (const c of columns) if (x.has(c) && y.has(c) && this.valuesEqual(x.get(c), y.get(c))) same++;
      // Gleiche Zeilennummer ist ein zusätzliches Indiz (wichtig bei kurzen Zeilen)
      return same / columns.size * 0.8 + (a[i].number === b[j].number ? 0.4 : 0);
    };
    const result = [];
    for (const op of new SequenceDiff().compare(a.map(key), b.map(key), similarity))
      result.push(...this.compareRow(a[op.a], b[op.b]));
    return result;
  }

  compareRow(rowA, rowB) {
    const columns = [...new Set([...(rowA?.cells.keys() ?? []), ...(rowB?.cells.keys() ?? [])])].sort((x, y) => x - y);
    return columns.map(column => {
      const x = rowA?.cells.get(column), y = rowB?.cells.get(column);
      const address = row => Utils.columnName(column) + row.number;
      const show = cell => !cell ? '' : cell.formula ? `${cell.value}  [${cell.formula}]`.trim() : cell.value;
      const notes = [];
      let type = 'equal';
      if (!x) type = 'onlyB';
      else if (!y) type = 'onlyA';
      else {
        if (!this.valuesEqual(x, y)) notes.push('Wert abweichend');
        if (x.logic !== y.logic) {
          notes.push(!x.formula ? 'A fester Wert, B Formel' : !y.formula ? 'A Formel, B fester Wert' : 'Formel abweichend');
        }
        if (x.format !== null && y.format !== null && x.format !== y.format)
          notes.push(`Zahlenformat: ${x.format} → ${y.format}`);
        if (notes.length) type = 'changed';
      }
      return {
        type, locA: x ? address(rowA) : '', locB: y ? address(rowB) : '',
        a: show(x), b: show(y), note: notes.join('; ')
      };
    });
  }

  /* ---------- Eingebettete Objekte und Metadaten ---------- */

  compareObjects(a, b) {
    const rest = [...b];
    const rows = a.map(x => {
      const i = rest.findIndex(y => y.hash === x.hash && y.kind === x.kind);
      const y = i >= 0 ? rest.splice(i, 1)[0] : null;
      return { type: y ? 'equal' : 'onlyA', locA: x.kind, locB: y?.kind ?? '', a: x.name, b: y?.name ?? '', note: '' };
    });
    rows.push(...rest.map(y => ({ type: 'onlyB', locA: '', locB: y.kind, a: '', b: y.name, note: '' })));
    const counts = { equal: 0, changed: 0, onlyA: 0, onlyB: 0 };
    for (const row of rows) counts[row.type]++;
    return rows.length ? { name: 'Eingebettete Bilder, Objekte, Makros', type: 'objects', rows, counts } : null;
  }

  compareInfo(a, b) {
    return [...new Set([...a.keys(), ...b.keys()])]
      .map(key => ({ key, a: a.get(key) ?? '–', b: b.get(key) ?? '–' }));
  }
}
