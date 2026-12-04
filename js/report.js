'use strict';

const el = (...args) => Utils.element(...args);

/** Stellt das Vergleichsergebnis dar und exportiert es. */
class ReportView {
  static PAGE_SIZE = 500;
  static LABELS = { equal: 'Gleich', changed: 'Geändert', onlyA: 'Nur in A', onlyB: 'Nur in B' };

  constructor(container) { this.container = container; }

  render(result) {
    this.result = result;
    this.showEqual = false;
    this.container.replaceChildren(
      this.verdictCard(), this.overviewCard(), this.uncheckedCard(),
      this.detailsCard(), this.visualCard() ?? '', this.infoCard()
    );
  }

  static differences(counts) { return counts.changed + counts.onlyA + counts.onlyB; }

  /** Gesamturteil. „Gleich“ gilt immer nur für das tatsächlich Geprüfte. */
  verdict() {
    const r = this.result;
    if (r.identicalBytes) return ['ok', 'Die Dateien sind bitgenau identisch.', 'Jedes Byte stimmt überein.'];
    if (!r.contentChecked) return ['bad', 'Die Dateien sind NICHT identisch.',
      'Der Inhalt konnte nicht verglichen werden. Details siehe „Nicht geprüft“.'];
    const textDiffs = r.sections.reduce((sum, s) => sum + ReportView.differences(s.counts), 0);
    const pageDiffs = r.visual?.pages.filter(p => p.type !== 'equal').length ?? 0;
    if (textDiffs || pageDiffs || r.notes.length) {
      const parts = [`${textDiffs} abweichende Einträge im Inhalt`];
      if (r.visual) parts.push(`${pageDiffs} optisch abweichende Seiten`);
      if (r.notes.length) parts.push(`${r.notes.length} allgemeine Hinweise`);
      return ['bad', 'Unterschiede gefunden', parts.join(' · ')];
    }
    if (r.critical) return ['warn', 'Keine Aussage zur Gleichheit möglich',
      'Im geprüften Teil wurde nichts Abweichendes gefunden, aber wesentliche Inhalte konnten nicht geprüft werden.'];
    return ['warn', 'Keine Unterschiede in den geprüften Inhalten',
      'Die Dateien sind aber nicht bitgenau identisch. Beachte den Abschnitt „Nicht geprüft“ und die Dateiinformationen.'];
  }

  verdictCard() {
    const [level, title, text] = this.verdict();
    const csv = el('button', { class: 'secondary' }, 'Bericht als CSV');
    csv.addEventListener('click', () => this.downloadCsv());
    const print = el('button', { class: 'secondary' }, 'Drucken / als PDF speichern');
    print.addEventListener('click', () => window.print());
    return el('section', { class: `card verdict ${level}` },
      el('h2', {}, title), el('p', {}, text),
      el('p', { class: 'muted' }, `A: ${this.result.files[0].name}  ·  B: ${this.result.files[1].name}`),
      el('div', { class: 'actions toolbar' }, csv, print));
  }

  table(head, rows, className = '') {
    return el('div', { class: 'scroll' }, el('table', { class: className },
      el('thead', {}, el('tr', {}, ...head.map(h => el('th', {}, h)))),
      el('tbody', {}, ...rows)));
  }

  row(values, className = '') {
    return el('tr', { class: className }, ...values.map(v => el('td', {}, v)));
  }

  overviewCard() {
    const rows = this.result.sections.map(s => {
      const c = s.counts, total = c.equal + ReportView.differences(c);
      // Abrunden, damit 100 % nur bei vollständiger Übereinstimmung erscheint
      const share = total ? `${(Math.floor(c.equal / total * 1000) / 10).toLocaleString('de-DE')} %` : '–';
      return this.row([s.name, String(c.equal), String(c.changed), String(c.onlyA), String(c.onlyB), share]);
    });
    return el('section', { class: 'card' }, el('h2', {}, 'Übersicht'),
      rows.length ? this.table(['Bereich', 'Gleich', 'Geändert', 'Nur in A', 'Nur in B', 'Übereinstimmung'], rows)
        : el('p', {}, 'Keine vergleichbaren Inhalte.'),
      el('p', { class: 'muted' }, 'Gezählt werden Zeilen, Absätze oder Sätze beim Text und Zellen bei Tabellen.'),
      ...this.result.notes.map(n => el('p', {}, `⚠ ${n}`)));
  }

  uncheckedCard() {
    const items = this.result.unchecked;
    if (!items.length) return '';
    return el('section', { class: 'card' }, el('h2', {}, 'Nicht geprüft'),
      el('ul', {}, ...items.map(t => el('li', {}, t))));
  }

  detailsCard() {
    if (!this.result.sections.length) return '';
    const toggle = el('input', { type: 'checkbox' });
    const body = el('div');
    const draw = () => body.replaceChildren(...this.result.sections.map(s => this.sectionDetails(s)));
    toggle.addEventListener('change', () => { this.showEqual = toggle.checked; draw(); });
    draw();
    return el('section', { class: 'card' }, el('h2', {}, 'Details'),
      el('label', { class: 'toolbar' }, toggle, ' Übereinstimmungen mit anzeigen'), body);
  }

  sectionDetails(section) {
    const differences = ReportView.differences(section.counts);
    const rows = section.rows.filter(r => this.showEqual || r.type !== 'equal');
    const details = el('details', {},
      el('summary', {}, `${section.name} – ${differences ? `${differences} Unterschiede` : 'keine Unterschiede'}, ${section.counts.equal} gleich`));
    if (differences) details.open = true;
    if (!rows.length) {
      details.append(el('p', { class: 'muted' }, section.counts.equal ? 'Alle Einträge stimmen überein.' : 'Keine Einträge.'));
      return details;
    }
    // Große Ergebnisse schrittweise anzeigen, damit der Browser flüssig bleibt
    const tableBox = this.table(['Status', 'Ort A', 'Inhalt A', 'Ort B', 'Inhalt B'], [], 'diff-table');
    const tbody = tableBox.querySelector('tbody');
    const more = el('button', { class: 'secondary toolbar' }, 'Weitere anzeigen');
    let shown = 0;
    const append = () => {
      for (const r of rows.slice(shown, shown + ReportView.PAGE_SIZE)) tbody.append(this.diffRow(r));
      shown += ReportView.PAGE_SIZE;
      more.hidden = shown >= rows.length;
      more.textContent = `Weitere anzeigen (${rows.length - shown} übrig)`;
    };
    more.addEventListener('click', append);
    append();
    details.append(tableBox, more);
    return details;
  }

  diffRow(r) {
    const [a, b] = r.type === 'changed' ? this.highlight(r.a, r.b) : [[r.a], [r.b]];
    const status = el('td', { class: 'loc' }, ReportView.LABELS[r.type]);
    if (r.note) status.append(el('br'), r.note);
    return el('tr', { class: r.type }, status,
      el('td', { class: 'loc' }, r.locA), el('td', { class: 'content' }, ...a),
      el('td', { class: 'loc' }, r.locB), el('td', { class: 'content' }, ...b));
  }

  /** Abweichende Wörter und Zeichenfolgen markieren. */
  highlight(textA, textB) {
    const split = t => t.match(/[\p{L}\p{N}]+|\s+|[^\p{L}\p{N}\s]/gu) ?? [];
    const a = split(textA), b = split(textB);
    const outA = [], outB = [];
    for (const op of new SequenceDiff(1000).compare(a, b)) {
      if (op.type === 'equal') { outA.push(a[op.a]); outB.push(b[op.b]); }
      else if (op.type === 'onlyA') outA.push(el('mark', { class: 'del' }, a[op.a]));
      else outB.push(el('mark', { class: 'ins' }, b[op.b]));
    }
    return [outA, outB];
  }

  visualCard() {
    const visual = this.result.visual;
    if (!visual) return null;
    const equal = visual.pages.filter(p => p.type === 'equal').map(p => p.number);
    const blocks = visual.pages.filter(p => p.type !== 'equal').map(p => {
      if (p.type !== 'changed') return el('p', {}, `Seite ${p.number}: ${ReportView.LABELS[p.type]}`);
      const percent = (p.share * 100).toLocaleString('de-DE', { maximumFractionDigits: 3 });
      const captions = ['A', 'B', 'Abweichungen (rot)'];
      return el('div', {},
        el('h3', {}, `Seite ${p.number}: ${percent} % der Fläche abweichend${p.sizeDiffers ? ', Seitengröße verschieden' : ''}`),
        el('div', { class: 'pages' }, ...p.images.map((c, i) => el('figure', {}, el('figcaption', {}, captions[i]), c))));
    });
    return el('section', { class: 'card' }, el('h2', {}, 'Optischer Seitenvergleich'),
      el('p', {}, equal.length ? `Optisch ohne erkennbare Abweichung: Seite ${equal.join(', ')}` : 'Keine Seite ist optisch gleich.'),
      el('p', { class: 'muted' }, 'Verglichen werden jeweils gleiche Seitennummern. Nach einer eingefügten Seite weichen daher alle folgenden ab. Sehr feine oder sehr blasse Unterschiede können unerkannt bleiben.'),
      ...blocks);
  }

  infoCard() {
    const [a, b] = this.result.files;
    const entries = [
      { key: 'Dateiname', a: a.name, b: b.name },
      { key: 'Dateigröße', a: Utils.formatSize(a.size), b: Utils.formatSize(b.size) },
      { key: 'SHA-256', a: a.hash ?? 'nicht verfügbar', b: b.hash ?? 'nicht verfügbar' },
      ...this.result.info
    ];
    return el('section', { class: 'card' }, el('h2', {}, 'Dateiinformationen'),
      el('p', { class: 'muted' }, 'Abweichungen hier zählen nicht als Inhaltsunterschied. Hervorgehobene Zeilen weichen ab.'),
      this.table(['Eigenschaft', 'A', 'B'], entries.map(e => this.row(
        [e.key, el('code', {}, e.a), el('code', {}, e.b)], e.a !== e.b ? 'changed' : ''))));
  }

  downloadCsv() {
    // Führende =, +, -, @ entschärfen, damit Excel nichts als Formel ausführt
    const cell = value => {
      let text = String(value);
      if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+([.,]\d+)?$/.test(text)) text = `'${text}`;
      return `"${text.replace(/"/g, '""')}"`;
    };
    const [, title, text] = this.verdict();
    const lines = [
      ['Ergebnis', title, text],
      ...this.result.files.map((f, i) => [`Datei ${'AB'[i]}`, f.name, f.hash ?? '']),
      ...this.result.notes.map(n => ['Hinweis', n]),
      ...this.result.unchecked.map(n => ['Nicht geprüft', n]),
      [],
      ['Bereich', 'Status', 'Ort A', 'Inhalt A', 'Ort B', 'Inhalt B', 'Bemerkung']
    ];
    for (const s of this.result.sections)
      for (const r of s.rows)
        lines.push([s.name, ReportView.LABELS[r.type], r.locA, r.a, r.locB, r.b, r.note]);
    for (const p of this.result.visual?.pages ?? [])
      lines.push(['Optischer Vergleich', ReportView.LABELS[p.type], `Seite ${p.number}`]);

    const blob = new Blob(['﻿' + lines.map(l => l.map(cell).join(';')).join('\r\n')], { type: 'text/csv' });
    const link = el('a', { href: URL.createObjectURL(blob), download: 'vergleichsbericht.csv' });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
}
