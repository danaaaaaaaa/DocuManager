'use strict';

/*
 * Einheitliches Dokumentmodell, das alle Leser liefern:
 *   sections: [{ name, type: 'text',  lines: [{ text, loc }] }
 *            | { name, type: 'table', rows:  [{ number, cells: Map<Spalte, {value, formula, format}> }] }]
 *   info:     Map<Bezeichnung, Wert>   Metadaten (zählen nicht als Inhaltsunterschied)
 *   objects:  [{ kind, name, hash }]   eingebettete Bilder, Makros usw.
 *   unchecked:[Text]                   alles, was NICHT geprüft werden konnte
 */
class DocumentModel {
  constructor() {
    this.sections = [];
    this.info = new Map();
    this.objects = [];
    this.unchecked = [];
  }

  addText(name, lines) {
    if (lines.length) this.sections.push({ name, type: 'text', lines });
  }
}

/** Basisklasse für XLSX, DOCX und PPTX (ZIP-Archive mit XML-Dateien). */
class OfficeReader {
  async read(buffer) {
    this.zip = await JSZip.loadAsync(buffer);
    this.model = new DocumentModel();
    await this.readContent();
    await this.readInfo();
    await this.readObjects();
    return this.model;
  }

  async xml(path) {
    const file = this.zip.file(path);
    if (!file) return null;
    const doc = new DOMParser().parseFromString(await file.async('string'), 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error(`Beschädigtes XML: ${path}`);
    return doc;
  }

  /** Alle Elemente mit diesem Namen, unabhängig vom XML-Namensraum. */
  all(node, name) { return node ? [...node.getElementsByTagNameNS('*', name)] : []; }

  attr(node, localName) {
    return [...(node?.attributes ?? [])].find(a => a.localName === localName)?.value ?? null;
  }

  /** Beziehungen (rId -> Zielpfad) zu einer XML-Datei. */
  async relations(path) {
    const slash = path.lastIndexOf('/');
    const folder = path.slice(0, slash);
    const doc = await this.xml(`${folder}/_rels/${path.slice(slash + 1)}.rels`);
    const map = new Map();
    for (const rel of this.all(doc, 'Relationship')) {
      const target = rel.getAttribute('Target');
      const parts = (target.startsWith('/') ? target.slice(1) : `${folder}/${target}`).split('/');
      const resolved = [];
      for (const p of parts) p === '..' ? resolved.pop() : resolved.push(p);
      map.set(rel.getAttribute('Id'), { path: resolved.join('/'), type: rel.getAttribute('Type') });
    }
    return map;
  }

  /** Dateien nach Muster, numerisch sortiert (header2 vor header10). */
  files(pattern) {
    return Object.keys(this.zip.files)
      .filter(n => pattern.test(n) && !this.zip.files[n].dir)
      .sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
  }

  async readInfo() {
    const labels = { creator: 'Autor', lastModifiedBy: 'Zuletzt geändert von', created: 'Erstellt',
      modified: 'Geändert', title: 'Titel', revision: 'Revision' };
    const core = await this.xml('docProps/core.xml');
    for (const [tag, label] of Object.entries(labels)) {
      const node = this.all(core, tag)[0];
      if (node) this.model.info.set(label, node.textContent);
    }
  }

  async readObjects() {
    for (const name of this.files(/\/(media|embeddings)\/|vbaProject\.bin$/)) {
      const data = await this.zip.file(name).async('arraybuffer');
      this.model.objects.push({
        kind: name.endsWith('vbaProject.bin') ? 'Makros' : 'Bild/Objekt',
        name: name.split('/').pop(),
        hash: await Utils.sha256(data) ?? `Größe ${data.byteLength}`
      });
    }
    if (this.files(/\/charts\/chart[^/]*\.xml$/).length)
      this.model.unchecked.push('Diagramme: Gestaltung und Datenbezüge werden nicht verglichen.');
    if (this.files(/\/diagrams\/data[^/]*\.xml$/).length)
      this.model.unchecked.push('SmartArt-Grafiken werden nicht verglichen.');
  }
}

/** Excel-Arbeitsmappen: Werte, Formeln, Zahlenformate, Blattstatus. */
class XlsxReader extends OfficeReader {
  async readContent() {
    const workbook = await this.xml('xl/workbook.xml');
    if (!workbook) throw new Error('Keine gültige Excel-Datei.');
    const rels = await this.relations('xl/workbook.xml');
    this.date1904 = ['1', 'true'].includes(this.all(workbook, 'workbookPr')[0]?.getAttribute('date1904'));
    const shared = this.all(await this.xml('xl/sharedStrings.xml'), 'si').map(si => this.richText(si));
    const formats = await this.readFormats();
    const structure = [];

    for (const sheet of this.all(workbook, 'sheet')) {
      const name = sheet.getAttribute('name');
      const rel = rels.get(this.attr(sheet, 'id'));
      if (!rel?.type.endsWith('/worksheet')) {
        this.model.unchecked.push(`Blatt „${name}“ ist kein Tabellenblatt (z. B. Diagrammblatt).`);
        continue;
      }
      const doc = await this.xml(rel.path);
      this.model.sections.push({ name, type: 'table', rows: this.readRows(doc, shared, formats) });

      // Struktur: ausgeblendete Elemente und verbundene Zellen
      const state = sheet.getAttribute('state');
      if (state && state !== 'visible') structure.push(`Blatt „${name}“ ist ausgeblendet`);
      const hidden = n => ['1', 'true'].includes(n.getAttribute('hidden'));
      for (const row of this.all(doc, 'row').filter(hidden))
        structure.push(`„${name}“: Zeile ${row.getAttribute('r')} ausgeblendet`);
      for (const col of this.all(doc, 'col').filter(hidden))
        structure.push(`„${name}“: Spalten ${Utils.columnName(+col.getAttribute('min'))}–${Utils.columnName(+col.getAttribute('max'))} ausgeblendet`);
      for (const merge of this.all(doc, 'mergeCell'))
        structure.push(`„${name}“: verbunden ${merge.getAttribute('ref')}`);
    }

    for (const def of this.all(workbook, 'definedName'))
      structure.push(`Name „${def.getAttribute('name')}“ = ${def.textContent}`);
    this.model.addText('Struktur (Ausblendungen, Verbünde, Namen)', structure.map(text => ({ text, loc: '' })));

    if (this.files(/^xl\/(comments|threadedComments)/).length) await this.readComments();
    if (this.files(/^xl\/pivotTables\//).length)
      this.model.unchecked.push('Pivot-Tabellen: Nur die sichtbaren Zellwerte werden verglichen, nicht die Definition.');
    this.model.unchecked.push('Excel: Farben, Schriften, bedingte Formatierung und Datenüberprüfung werden nicht verglichen. Formeln werden nicht neu berechnet (gespeicherte Ergebnisse).');
  }

  async readComments() {
    const lines = [];
    for (const path of this.files(/^xl\/comments[^/]*\.xml$|^xl\/threadedComments\/[^/]+\.xml$/)) {
      const doc = await this.xml(path);
      for (const c of [...this.all(doc, 'comment'), ...this.all(doc, 'threadedComment')])
        lines.push({ text: `${c.getAttribute('ref')}: ${this.all(c, 't').length ? this.richText(c) : c.textContent.trim()}`, loc: '' });
    }
    this.model.addText('Kommentare', lines);
  }

  /** Text aus <si>/<is>; phonetische Hilfstexte (rPh) werden ausgelassen. */
  richText(node) {
    return this.all(node, 't').filter(t => t.parentNode.localName !== 'rPh').map(t => t.textContent).join('');
  }

  /** Liefert je Zellstil den Formatcode. */
  async readFormats() {
    const styles = await this.xml('xl/styles.xml');
    const custom = new Map(this.all(styles, 'numFmt').map(f => [+f.getAttribute('numFmtId'), f.getAttribute('formatCode')]));
    const builtin = { 0: 'Standard', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%',
      11: '0.00E+00', 14: 'TT.MM.JJJJ', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM',
      19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'TT.MM.JJJJ h:mm', 45: 'mm:ss', 46: '[h]:mm:ss', 49: '@' };
    const xfs = this.all(this.all(styles, 'cellXfs')[0], 'xf');
    return xfs.map(xf => {
      const id = +(xf.getAttribute('numFmtId') ?? 0);
      return { code: custom.get(id) ?? builtin[id] ?? `Format ${id}`, id };
    });
  }

  readRows(doc, shared, formats) {
    const rows = [];
    const masters = new Map();   // gemeinsam genutzte Formeln
    let rowNumber = 0;
    for (const rowNode of this.all(doc, 'row')) {
      rowNumber = +(rowNode.getAttribute('r') ?? rowNumber + 1);
      const cells = new Map();
      let column = 0;
      for (const c of this.all(rowNode, 'c')) {
        const ref = c.getAttribute('r');
        column = ref ? Utils.columnNumber(ref.match(/^[A-Z]+/)[0]) : column + 1;
        const child = n => [...c.children].find(e => e.localName === n);
        const type = c.getAttribute('t');
        const format = formats[+(c.getAttribute('s') ?? 0)] ?? { code: 'Standard', id: 0 };
        let value = child('v')?.textContent ?? '';

        if (type === 's') value = shared[+value] ?? '';
        else if (type === 'inlineStr') value = this.richText(child('is'));
        else if (type === 'b') value = value === '1' ? 'WAHR' : 'FALSCH';
        else if ((!type || type === 'n') && value !== '') value = this.formatNumber(+value, format);

        const formula = this.readFormula(child('f'), rowNumber, column, masters);
        if (value === '' && !formula) continue;   // leere, nur formatierte Zellen
        const numeric = (!type || type === 'n') && typeof value === 'number';
        // Vergleichsform der Formel: Bezüge relativ zur eigenen Zelle
        const logic = this.relativeFormula(formula, rowNumber, column);
        cells.set(column, { value: String(value), number: numeric ? value : null, formula, logic, format: format.code });
      }
      if (cells.size) rows.push({ number: rowNumber, cells });
    }
    return rows;
  }

  /** Datumswerte lesbar machen; andere Zahlen bleiben Zahlen. */
  formatNumber(number, format) {
    const code = format.code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
    const isDate = (format.id >= 14 && format.id <= 22) || (format.id >= 45 && format.id <= 47) || /[ymdhsTJ]/.test(code.replace(/Standard|General/gi, ''));
    if (!isDate) return Number(number.toPrecision(15));
    const days = number + (this.date1904 ? 1462 : 0);
    const date = new Date(Math.round((days - 25569) * 86400000));
    if (Number.isNaN(date.getTime())) return number;
    const iso = date.toISOString();
    const day = iso.slice(0, 10).split('-').reverse().join('.');
    if (number < 1 && !this.date1904) return iso.slice(11, 19);
    return Number.isInteger(number) ? day : `${day} ${iso.slice(11, 19)}`;
  }

  readFormula(node, row, column, masters) {
    if (!node) return '';
    const text = node.textContent;
    if (node.getAttribute('t') !== 'shared') return text ? `=${text}` : '';
    const id = node.getAttribute('si');
    if (text) { masters.set(id, { text, row, column }); return `=${text}`; }
    const m = masters.get(id);
    return m ? `=${this.shiftFormula(m.text, row - m.row, column - m.column)}` : '=(gemeinsame Formel)';
  }

  /**
   * Ersetzt jeden Zellbezug über die Funktion "convert".
   * Texte, Blattnamen und Tabellenbezüge bleiben unverändert.
   */
  mapReferences(formula, convert) {
    const pattern = /("(?:[^"]|"")*"|'(?:[^']|'')*'|\[[^\]]*\])|(?<![A-Za-z0-9_.])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_(!])/g;
    return formula.replace(pattern, (match, skip, fixCol, col, fixRow, row) =>
      skip ? skip : convert(fixCol, col, fixRow, row));
  }

  /** "=B7*C7" in Zelle D7 und "=B8*C8" in D8 ergeben dieselbe Form. */
  relativeFormula(formula, ownRow, ownColumn) {
    return this.mapReferences(formula, (fixCol, col, fixRow, row) =>
      (fixCol ? `$${col}` : `S[${Utils.columnNumber(col) - ownColumn}]`) +
      (fixRow ? `$${row}` : `Z[${row - ownRow}]`));
  }

  /** Relative Zellbezüge verschieben (für gemeinsam genutzte Formeln). */
  shiftFormula(formula, dRow, dColumn) {
    return this.mapReferences(formula, (fixCol, col, fixRow, row) => {
      const newCol = fixCol ? col : Utils.columnName(Utils.columnNumber(col) + dColumn);
      return `${fixCol}${newCol}${fixRow}${fixRow ? row : +row + dRow}`;
    });
  }
}

/** Word-Dokumente: Haupttext, Kopf-/Fußzeilen, Fußnoten, Kommentare. */
class DocxReader extends OfficeReader {
  async readContent() {
    if (!this.zip.file('word/document.xml')) throw new Error('Keine gültige Word-Datei.');
    const parts = [
      ['Haupttext', /^word\/document\.xml$/],
      ['Kopfzeilen', /^word\/header\d*\.xml$/],
      ['Fußzeilen', /^word\/footer\d*\.xml$/],
      ['Fuß- und Endnoten', /^word\/(footnotes|endnotes)\.xml$/],
      ['Kommentare', /^word\/comments\.xml$/]
    ];
    let tracked = false;
    for (const [name, pattern] of parts) {
      const lines = [];
      for (const path of this.files(pattern)) {
        const doc = await this.xml(path);
        tracked ||= this.all(doc, 'ins').length + this.all(doc, 'del').length > 0;
        for (const p of this.all(doc, 'p')) {
          const text = this.paragraphText(p);
          if (text.trim()) lines.push({ text, loc: `Absatz ${lines.length + 1}` });
        }
      }
      this.model.addText(name, lines);
    }
    if (tracked) this.model.unchecked.push('Nachverfolgte Änderungen vorhanden: Verglichen wird der Stand „alle angenommen“.');
    this.model.unchecked.push('Word: Formatierung, Layout, automatische Nummerierung und Linkziele werden nicht verglichen.');
  }

  /** Text eines Absatzes (ohne verschachtelte Textfelder und ohne doppelte Fallback-Inhalte). */
  paragraphText(paragraph) {
    if (this.isFallback(paragraph)) return '';
    let text = '';
    for (const node of paragraph.getElementsByTagName('*')) {
      if (!['t', 'tab', 'br', 'sym'].includes(node.localName)) continue;
      let parent = node.parentNode;
      while (parent.localName !== 'p') parent = parent.parentNode;
      if (parent !== paragraph || this.isFallback(node) || node.parentNode.localName === 'tabs') continue;
      if (node.localName === 't') text += node.textContent;
      else if (node.localName === 'sym') text += `[Symbol ${this.attr(node, 'char')}]`;
      else text += ' ';
    }
    return text;
  }

  isFallback(node) {
    for (let n = node; n; n = n.parentNode) if (n.localName === 'Fallback') return true;
    return false;
  }
}

/** PowerPoint-Präsentationen: Folientexte und Notizen in Folienreihenfolge. */
class PptxReader extends OfficeReader {
  async readContent() {
    const presentation = await this.xml('ppt/presentation.xml');
    if (!presentation) throw new Error('Keine gültige PowerPoint-Datei.');
    const rels = await this.relations('ppt/presentation.xml');
    const slides = [], notes = [];
    let number = 0;
    for (const id of this.all(presentation, 'sldId')) {
      const rid = [...id.attributes].find(a => a.localName === 'id' && a.namespaceURI)?.value;
      const path = rels.get(rid)?.path;
      if (!path) continue;
      number++;
      slides.push(...await this.paragraphs(path, `Folie ${number}`));
      for (const rel of (await this.relations(path)).values())
        if (rel.type.endsWith('/notesSlide')) notes.push(...await this.paragraphs(rel.path, `Folie ${number}`));
    }
    this.model.info.set('Folienanzahl', String(number));
    this.model.addText('Folientexte', slides);
    this.model.addText('Notizen', notes);
    this.model.unchecked.push('PowerPoint: Layout, Gestaltung, Animationen, Folienmaster und Kommentare werden nicht verglichen.');
  }

  async paragraphs(path, loc) {
    const doc = await this.xml(path);
    return this.all(doc, 'p')
      .map(p => ({
        // Foliennummern-Felder auslassen, damit eingefügte Folien keine Scheinunterschiede erzeugen
        text: this.all(p, 't').filter(t => t.parentNode.getAttribute('type') !== 'slidenum').map(t => t.textContent).join(''),
        loc
      }))
      .filter(line => line.text.trim());
  }
}
