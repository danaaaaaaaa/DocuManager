'use strict';

/** Version der PDF-Bibliothek (pdf.js von Mozilla). */
const PDFJS_BASE = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/';

/** PDF-Dateien: Text, Formularfelder, Anmerkungen. */
class PdfReader {
  static async library() {
    if (!PdfReader.lib) {
      // "legacy"-Variante läuft auch in älteren Browsern (z. B. auf dem iPhone)
      PdfReader.lib = await import(`${PDFJS_BASE}legacy/build/pdf.min.mjs`);
      PdfReader.lib.GlobalWorkerOptions.workerSrc = `${PDFJS_BASE}legacy/build/pdf.worker.min.mjs`;
    }
    return PdfReader.lib;
  }

  async read(buffer) {
    const pdfjs = await PdfReader.library();
    const model = new DocumentModel();
    const pdf = await pdfjs.getDocument({
      data: new Uint8Array(buffer.slice(0)),   // Kopie: pdf.js übernimmt den Speicher
      cMapUrl: `${PDFJS_BASE}cmaps/`, cMapPacked: true,
      standardFontDataUrl: `${PDFJS_BASE}standard_fonts/`,
      wasmUrl: `${PDFJS_BASE}wasm/`
    }).promise;
    const lines = [], extras = [], emptyPages = [];

    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const pageLines = this.toLines((await page.getTextContent()).items);
      if (!pageLines.length) emptyPages.push(n);
      lines.push(...pageLines.map(text => ({ text, loc: `Seite ${n}` })));

      for (const a of await page.getAnnotations()) {
        let text = null;
        if (a.subtype === 'Widget') text = `Feld „${a.fieldName}“: ${[a.fieldValue].flat().join(', ')}`;
        else if (a.subtype === 'Link' && a.url) text = `Link: ${a.url}`;
        else if (a.contentsObj?.str) text = `${a.subtype}: ${a.contentsObj.str}`;
        if (text) extras.push({ text, loc: `Seite ${n}` });
      }
    }

    model.addText('Seitentext', lines);
    model.addText('Formularfelder, Kommentare, Links', extras);
    model.pdf = pdf;
    model.emptyPages = emptyPages;
    model.info.set('Seitenanzahl', String(pdf.numPages));
    const meta = (await pdf.getMetadata()).info ?? {};
    for (const [key, label] of [['Title', 'Titel'], ['Author', 'Autor'], ['Creator', 'Erstellt mit'],
      ['Producer', 'PDF-Erzeuger'], ['CreationDate', 'Erstellt'], ['ModDate', 'Geändert']])
      if (meta[key]) model.info.set(label, String(meta[key]));
    if (meta.IsSignaturesPresent)
      model.unchecked.push('Digitale Signaturen vorhanden: Ihre Gültigkeit wird nicht geprüft.');
    if (await pdf.getAttachments())
      model.unchecked.push('PDF enthält Dateianhänge: Diese werden nicht verglichen.');
    return model;
  }

  /** Setzt die einzelnen Textstücke einer Seite anhand ihrer Position zu Zeilen zusammen. */
  toLines(items) {
    const rows = [];
    for (const item of items) {
      if (!item.str?.trim()) continue;
      const [, , , , x, y] = item.transform;
      const tolerance = Math.max(2, (item.height || 8) * 0.4);
      let row = rows.find(r => Math.abs(r.y - y) <= tolerance);
      if (!row) rows.push(row = { y, parts: [] });
      row.parts.push({ x, width: item.width, height: item.height || 8, text: item.str });
    }
    return rows.sort((a, b) => b.y - a.y).map(row => {
      let line = '', end = null;
      for (const part of row.parts.sort((a, b) => a.x - b.x)) {
        if (end !== null && part.x - end > part.height * 0.15 && !line.endsWith(' ') && !part.text.startsWith(' ')) line += ' ';
        line += part.text;
        end = part.x + part.width;
      }
      return line.trim();
    });
  }
}

/** CSV- und TSV-Dateien als Tabelle. */
class CsvReader {
  async read(buffer) {
    const model = new DocumentModel();
    const text = Utils.decodeText(buffer).replace(/^﻿/, '');
    const rows = this.parse(text, this.detectDelimiter(text))
      .map((fields, i) => ({
        number: i + 1,
        cells: new Map(fields.flatMap((value, c) =>
          value === '' ? [] : [[c + 1, { value, number: null, formula: '', logic: '', format: null }]]))
      }))
      .filter(row => row.cells.size);
    model.sections.push({ name: 'CSV-Daten', type: 'table', rows });
    return model;
  }

  detectDelimiter(text) {
    const first = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, '');
    return [';', '\t', ',', '|'].map(d => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  }

  parse(text, delimiter) {
    const rows = [[]];
    let field = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch !== '"') field += ch;
        else if (text[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else if (ch === '"' && field === '') quoted = true;
      else if (ch === delimiter) { rows.at(-1).push(field); field = ''; }
      else if (ch === '\n') { rows.at(-1).push(field); field = ''; rows.push([]); }
      else if (ch !== '\r') field += ch;
    }
    rows.at(-1).push(field);
    return rows;
  }
}

/** Reine Textdateien. */
class TextReader {
  async read(buffer) {
    const model = new DocumentModel();
    const lines = Utils.decodeText(buffer).split(/\r\n|\r|\n/);
    model.sections.push({ name: 'Text', type: 'text', lines: lines.map((text, i) => ({ text, loc: `Zeile ${i + 1}` })) });
    return model;
  }
}

/** Wählt anhand der Dateiendung den passenden Leser. */
class ReaderFactory {
  static create(extension) {
    const readers = {
      pdf: PdfReader, xlsx: XlsxReader, xlsm: XlsxReader, xltx: XlsxReader,
      docx: DocxReader, docm: DocxReader, pptx: PptxReader, csv: CsvReader, tsv: CsvReader
    };
    const textTypes = ['txt', 'md', 'json', 'xml', 'html', 'htm', 'log', 'ini', 'yaml', 'yml',
      'js', 'css', 'py', 'sql', 'ifc', 'dxf'];
    if (readers[extension]) return new readers[extension]();
    return textTypes.includes(extension) ? new TextReader() : null;
  }
}
