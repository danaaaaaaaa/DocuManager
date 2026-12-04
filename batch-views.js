'use strict';

// Tabellenbau der Vergleichsansicht mitbenutzen (table/row greifen nicht auf den Zustand der Instanz zu)
const reportTables = new ReportView(null);

/** Zeigt gefundene Duplikate gruppenweise an. */
class DuplicateView {
  static KINDS = {
    bytes: ['Byte-identische Kopien', 'Die Dateien stimmen in jedem Byte überein.'],
    text: ['Inhaltsgleich', 'Der Text ist gleich, die Dateien sind aber nicht identisch (z. B. neu gespeichert oder anderes Format). Layout, Bilder und Formatierung sind hier nicht geprüft.'],
    similar: ['Ähnlich', 'Der Text stimmt zum großen Teil überein, es gibt aber Abweichungen. Mit „Vergleichen“ siehst du, welche.']
  };

  /** onCompare(dateiA, dateiB) öffnet den Zwei-Dateien-Vergleich. */
  constructor(onCompare) { this.onCompare = onCompare; }

  render(result, items) {
    const count = n => (n === 1 ? '1 Datei' : `${n} Dateien`);
    const surplus = result.groups.reduce((sum, g) => sum + g.members.length - 1, 0);
    const card = el('section', { class: 'card' }, el('h2', {}, 'Duplikate'),
      el('p', {}, result.groups.length
        ? `${count(items.length)} geprüft: ${result.groups.length === 1 ? '1 Gruppe' : `${result.groups.length} Gruppen`} gefunden. Pro Gruppe genügt eine Datei, ${surplus === 1 ? '1 Datei ist' : `${surplus} Dateien sind`} überzählig.`
        : `${count(items.length)} geprüft: keine Duplikate gefunden.`));

    for (const group of result.groups) {
      const [title, text] = DuplicateView.KINDS[group.kind];
      const rows = group.members.map((member, position) => this.memberRow(member, position, group, items));
      card.append(el('details', { open: '' },
        el('summary', {}, `${title} – ${count(group.members.length)}`),
        el('p', { class: 'muted' }, text),
        reportTables.table(['Datei', 'Größe', 'Geändert', 'Hinweis'], rows)));
    }

    if (!result.similarityChecked)
      card.append(el('p', {}, `⚠ Mehr als ${DuplicateFinder.MAX_SIMILARITY} verschiedene Texte: Die Suche nach ähnlichen Dateien wurde ausgelassen. Byte-Kopien und inhaltsgleiche Dateien wurden gefunden.`));
    card.append(this.limits(result, items));
    return card;
  }

  memberRow(member, position, group, items) {
    const item = items[member.index];
    const notes = [];
    const copyOfFirst = member.copy && member.copy === group.members[0].copy;
    if (position === 0) notes.push('älteste Datei (vermutlich Original)');
    if (member.copy) notes.push(`Byte-Kopie, Gruppe ${member.copy}`);
    if (group.kind === 'similar' && position > 0 && !copyOfFirst)
      notes.push(member.similarity === 1 ? 'Text gleich wie die erste, Datei aber anders'
        : `${(Math.floor(member.similarity * 1000) / 10).toLocaleString('de-DE')} % Textübereinstimmung mit der ersten`);
    if (item.ocrUsed) notes.push('Text per OCR gelesen');
    const cell = el('span', {}, notes.join(' · '));
    if (group.kind !== 'bytes' && position > 0 && !copyOfFirst) {
      const button = el('button', { class: 'secondary' }, 'Vergleichen');
      button.addEventListener('click', () => this.onCompare(items[group.members[0].index].file, item.file));
      cell.append(' ', button);
    }
    return reportTables.row([item.name, Utils.formatSize(item.size), new Date(item.modified).toLocaleDateString('de-DE'), cell]);
  }

  /** Dateien, bei denen nur Byte-Kopien erkannt werden konnten, und Lesefehler. */
  limits(result, items) {
    const lines = [];
    for (const i of result.notComparable) {
      const item = items[i];
      const reason = item.error ?? item.notes[0] ?? 'Kein auslesbarer Text';
      lines.push(`${item.name}: ${reason}. Nur Byte-Kopien werden erkannt.`);
    }
    if (!lines.length) return el('p', { class: 'muted' }, 'Hinweis: „Gleich“ bezieht sich auf Dateiinhalt bzw. Text, nicht auf Aussehen oder Formatierung.');
    return el('details', {}, el('summary', {}, `Nicht inhaltlich prüfbar: ${lines.length === 1 ? '1 Datei' : `${lines.length} Dateien`}`),
      el('ul', {}, ...lines.map(text => el('li', {}, text))));
  }
}

/** Tabelle mit Namensvorschlägen, bearbeitbar, mit ZIP-Export der umbenannten Kopien. */
class RenameView {
  static LIMIT_BYTES = 800 * 1024 * 1024;   // größere ZIP-Dateien scheitern in vielen Browsern

  constructor(setStatus) { this.setStatus = setStatus; }

  /** rows: [{ item, date, company, topic, include }] mit Feldern { value, confidence, hint } */
  render(rows) {
    this.rows = rows;
    this.strip = el('input', { type: 'checkbox', checked: '' });
    this.skipCopies = el('input', { type: 'checkbox', checked: '' });
    this.count = el('span', { class: 'muted' });

    const body = rows.map((row, i) => this.buildRow(row, i));
    const all = el('button', { class: 'secondary' }, 'Alle auswählen');
    const none = el('button', { class: 'secondary' }, 'Keine auswählen');
    const download = el('button', {}, 'ZIP mit umbenannten Kopien herunterladen');
    all.addEventListener('click', () => this.selectAll(true));
    none.addEventListener('click', () => this.selectAll(false));
    download.addEventListener('click', () => this.exportZip());
    this.strip.addEventListener('change', () => this.refresh());

    const card = el('section', { class: 'card' }, el('h2', {}, 'Umbenennen nach jjmmtt_firma_thema'),
      el('p', { class: 'muted' }, 'Die Vorschläge werden automatisch aus dem Text gelesen und können falsch sein. Gelb markierte Zeilen sind unsicher und zunächst nicht ausgewählt. Alle Felder lassen sich ändern. Die Originale bleiben unverändert: Ein Browser darf Dateien nicht selbst umbenennen, du erhältst Kopien mit neuem Namen in einer ZIP-Datei.'),
      el('label', {}, this.strip, ' Rechtsform (GmbH, AG …) im Namen weglassen'),
      el('label', {}, this.skipCopies, ' Byte-identische Kopien nur einmal in die ZIP-Datei aufnehmen'),
      reportTables.table(['', 'Datei', 'jjmmtt', 'Firma', 'Thema', 'Neuer Name', 'Herkunft'], body, 'batch-table'),
      el('div', { class: 'actions toolbar' }, all, none, download), this.count);
    this.refresh();
    return card;
  }

  buildRow(row, i) {
    const { item } = row;
    const input = (value, extra = {}) => el('input', { type: 'text', value, ...extra });
    const check = el('input', { type: 'checkbox' });
    check.checked = row.include;
    const date = input(row.date.value, { inputmode: 'numeric', maxlength: '6', size: '7' });
    const company = input(row.company.value, { list: `candidates-${i}` });
    const topic = input(row.topic.value);
    const list = el('datalist', { id: `candidates-${i}` }, ...row.company.candidates.map(c => el('option', { value: c })));
    const preview = el('td', { class: 'name' });
    const origin = el('td', {}, ...[['Datum', row.date], ['Firma', row.company], ['Thema', row.topic]]
      .map(([label, field]) => el('div', {}, el('span', { class: `conf conf-${field.confidence}` }, `${label}: ${field.confidence}`), ` – ${field.hint}`)),
      ...[item.error, ...item.notes].filter(Boolean).map(text => el('div', {}, `⚠ ${text}`)));
    const tr = el('tr', {}, el('td', {}, check), el('td', {}, item.name), el('td', {}, date), el('td', {}, company, list),
      el('td', {}, topic), preview, origin);

    for (const control of [check, date, company, topic]) control.addEventListener('input', () => this.refresh());
    row.view = { check, date, company, topic, preview, tr };
    if (!row.include) tr.classList.add('unsure');
    return tr;
  }

  /** Aktuelle Eingaben einer Zeile: gültiges Datum? Neuer Name? */
  current(row) {
    const v = row.view;
    const date = v.date.value.replace(/\D/g, '');
    return {
      include: v.check.checked,
      valid: /^\d{6}$/.test(date),
      name: FileNamer.compose({ date, company: v.company.value, topic: v.topic.value }, row.item.ext, this.strip.checked)
    };
  }

  refresh() {
    let selected = 0;
    for (const row of this.rows) {
      const state = this.current(row);
      row.view.preview.textContent = state.valid ? state.name : 'Datum muss aus 6 Ziffern bestehen (jjmmtt)';
      row.view.tr.classList.toggle('invalid', !state.valid);
      if (state.include && state.valid) selected++;
    }
    this.count.textContent = `${selected} von ${this.rows.length} Dateien ausgewählt`;
  }

  selectAll(value) {
    for (const row of this.rows) row.view.check.checked = value;
    this.refresh();
  }

  async exportZip() {
    const chosen = this.rows.filter(row => { const s = this.current(row); return s.include && s.valid; });
    if (!chosen.length) return this.setStatus('Keine Datei ausgewählt.');
    const total = chosen.reduce((sum, row) => sum + row.item.size, 0);
    if (total > RenameView.LIMIT_BYTES)
      return this.setStatus(`Die Auswahl ist zu groß für einen Download (${Math.round(total / 1048576)} MB, erlaubt ${RenameView.LIMIT_BYTES / 1048576} MB). Bitte in Teilen exportieren.`);

    const zip = new JSZip(), used = new Set(), seen = new Set();
    const mapping = [['Alter Name', 'Neuer Name']];
    const checks = [];   // Name im ZIP und Prüfsumme des Originals, für die Kontrolle nach dem Erstellen
    let skipped = 0;
    for (const row of chosen) {
      const { item } = row;
      if (this.skipCopies.checked && item.hash && seen.has(item.hash)) { skipped++; continue; }
      if (item.hash) seen.add(item.hash);
      const name = FileNamer.unique(this.current(row).name, used);
      zip.file(name, item.file, { date: new Date(item.modified) });   // Änderungsdatum bleibt erhalten
      mapping.push([item.name, name]);
      checks.push({ name, hash: item.hash });
    }
    zip.file('Umbenennung.csv', '﻿' + mapping.map(r => r.map(Utils.csvCell).join(';')).join('\r\n'));

    this.setStatus('ZIP-Datei wird erstellt …');
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' },
      meta => this.setStatus(`ZIP-Datei wird erstellt … ${Math.round(meta.percent)} %`));

    // Kontrolle: Nur wenn jede Datei im ZIP bitgenau dem Original entspricht, startet der Download
    const verifiable = checks.every(c => c.hash);
    if (verifiable) {
      this.setStatus('Kontrolle: Dateien im ZIP werden mit den Originalen verglichen …');
      const problem = await this.verify(blob, checks);
      if (problem) return this.setStatus(`Abbruch, es wurde nichts heruntergeladen: ${problem}`);
    }
    Utils.download(blob, 'umbenannt.zip');
    this.setStatus(`ZIP-Datei mit ${mapping.length - 1} Dateien erstellt${skipped ? `, ${skipped} Byte-Kopien ausgelassen` : ''}. `
      + (verifiable ? 'Kontrolle bestanden: Jede Datei ist bitgenau gleich dem Original (SHA-256). '
        : 'Die Kontrolle per Prüfsumme war in diesem Browser nicht möglich. ')
      + 'Die Zuordnung steht in Umbenennung.csv.');
  }

  /** Öffnet das fertige ZIP erneut und vergleicht jede Datei per SHA-256 mit dem Original. Liefert einen Fehlertext oder null. */
  async verify(blob, checks) {
    const zip = await JSZip.loadAsync(blob, { checkCRC32: true });
    for (const { name, hash } of checks) {
      const entry = zip.file(name);
      if (!entry) return `„${name}“ fehlt im ZIP.`;
      if (await Utils.sha256(await entry.async('arraybuffer')) !== hash) return `„${name}“ weicht vom Original ab.`;
    }
    return null;
  }
}
