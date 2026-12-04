'use strict';

/**
 * Liest eine Datei für den Stapel-Bereich ein und liefert einen „Eintrag“:
 * { file, name, ext, size, modified, hash, lines: [{ text, page }], text, notes: [], error, ocrUsed, ocrConfidence }
 * "text" ist der normalisierte Gesamttext für den Duplikatvergleich.
 */
class BatchExtractor {
  static IMAGE_TYPES = ['jpg', 'jpeg', 'png', 'webp', 'bmp'];
  static OCR_SCALE = 3;               // Auflösung für die Texterkennung (ca. 215 dpi)
  static OCR_PIXELS = 6000000;        // Obergrenze je Seite (Speicher)
  static MAX_TEXT = 200000;           // längere Texte werden für den Vergleich gekürzt

  /** options: { ocr: boolean, ocrPages: number }, ocr: OcrEngine */
  constructor(options, ocr) {
    this.options = options;
    this.ocr = ocr;
    this.renderer = new VisualComparer();   // liefert die PDF-Seite als Bild (vorhandene Methode)
    this.ocrError = null;
  }

  async extract(file, progress) {
    const ext = file.name.includes('.') ? file.name.split('.').pop().toLowerCase() : '';
    const item = {
      file, name: file.name, ext: ext ? `.${ext}` : '', size: file.size, modified: file.lastModified,
      hash: null, lines: [], text: '', notes: [], error: null, ocrUsed: false, ocrConfidence: null
    };
    let model = null;
    try {
      const buffer = await file.arrayBuffer();
      item.hash = await Utils.sha256(buffer);
      if (BatchExtractor.IMAGE_TYPES.includes(ext)) await this.readImage(item, progress);
      else {
        const reader = ReaderFactory.create(ext);
        if (!reader) item.notes.push('Format wird inhaltlich nicht unterstützt, nur Byte-Kopien werden erkannt.');
        else {
          model = await reader.read(buffer);
          this.collectLines(item, model);
          if (model.pdf) await this.ocrEmptyPages(item, model, progress);
        }
      }
    } catch (error) {
      console.error(error);
      item.error = error?.name === 'PasswordException' ? 'Passwortgeschützt' : `Nicht lesbar (${error.message})`;
    } finally {
      await model?.pdf?.loadingTask?.destroy();   // Speicher der PDF-Bibliothek freigeben
    }
    item.text = item.lines.map(l => l.text).join(' ').normalize('NFC').toLowerCase()
      .replace(/\s+/g, ' ').trim().slice(0, BatchExtractor.MAX_TEXT);
    return item;
  }

  /** Alle Textzeilen des Dokumentmodells mit Seitenzahl. Kopfzeilen (Word) stehen vorn. */
  collectLines(item, model) {
    const page = loc => Number(/^(?:Seite|Folie) (\d+)/.exec(loc)?.[1] ?? 1);
    const sections = [...model.sections].sort((a, b) => (b.name === 'Kopfzeilen') - (a.name === 'Kopfzeilen'));
    for (const section of sections) {
      if (section.type === 'text')
        item.lines.push(...section.lines.map(l => ({ text: l.text, page: page(l.loc) })));
      else if (section.type === 'table')
        item.lines.push(...section.rows.map(r => ({ text: [...r.cells.values()].map(c => c.value).join(' '), page: 1 })));
    }
  }

  /** Startet die Texterkennung; bei einem Fehler (z. B. offline) wird sie für den Rest ausgeschaltet. */
  async ocrReady(item, progress) {
    if (!this.options.ocr) return false;
    if (!this.ocrError) {
      try { await this.ocr.start(progress); return true; }
      catch (error) { this.ocrError = error.message; }
    }
    item.notes.push(`OCR nicht verfügbar: ${this.ocrError}`);
    return false;
  }

  /** PDF-Seiten ohne auslesbaren Text (Scans) per OCR lesen, höchstens die ersten Seiten. */
  async ocrEmptyPages(item, model, progress) {
    const empty = model.emptyPages ?? [];
    if (!empty.length) return;
    const list = empty.length > 5 ? `${empty.slice(0, 5).join(', ')} …` : empty.join(', ');
    if (!this.options.ocr) {
      item.notes.push(`Seite ${list} ohne Text (Scan?). Die Texterkennung ist ausgeschaltet.`);
      return;
    }
    if (!await this.ocrReady(item, progress)) return;

    const pages = empty.slice(0, this.options.ocrPages);
    const confidence = [];
    for (const number of pages) {
      progress(`${item.name}: Texterkennung Seite ${number} …`);
      const canvas = await this.renderer.render(model.pdf, number, BatchExtractor.OCR_SCALE, BatchExtractor.OCR_PIXELS);
      const result = await this.ocr.recognize(canvas);
      canvas.width = canvas.height = 0;   // Speicher freigeben
      item.lines.push(...result.lines.map(text => ({ text, page: number })));
      confidence.push(result.confidence);
    }
    item.lines.sort((a, b) => a.page - b.page);
    this.finishOcr(item, confidence);
    if (empty.length > pages.length)
      item.notes.push(`Nur ${pages.length} von ${empty.length} Seiten ohne Text wurden per OCR gelesen.`);
  }

  /** Bilddateien (Foto oder Scan als JPG/PNG) per OCR lesen. */
  async readImage(item, progress) {
    if (!await this.ocrReady(item, progress)) {
      if (!this.options.ocr) item.notes.push('Bild: Die Texterkennung ist ausgeschaltet, nur Byte-Kopien werden erkannt.');
      return;
    }
    progress(`${item.name}: Texterkennung …`);
    const bitmap = await createImageBitmap(item.file);
    const factor = Math.min(1, 3500 / Math.max(bitmap.width, bitmap.height));
    const canvas = Utils.element('canvas');
    canvas.width = Math.round(bitmap.width * factor);
    canvas.height = Math.round(bitmap.height * factor);
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const result = await this.ocr.recognize(canvas);
    canvas.width = canvas.height = 0;
    item.lines = result.lines.map(text => ({ text, page: 1 }));
    this.finishOcr(item, [result.confidence]);
  }

  finishOcr(item, confidence) {
    item.ocrUsed = true;
    item.ocrConfidence = confidence.reduce((a, b) => a + b, 0) / confidence.length;
    if (item.ocrConfidence < 70)
      item.notes.push(`Texterkennung unsicher (${Math.round(item.ocrConfidence)} %): Vorschläge bitte genau prüfen.`);
  }
}
