'use strict';

/** Texterkennung (OCR) mit Tesseract.js. Das Programm wird erst beim ersten Bedarf nachgeladen. */
class OcrEngine {
  static SCRIPT = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

  constructor(language = 'deu') {
    this.language = language;
    this.worker = null;
  }

  /** Lädt Programm und Sprachdaten (einige MB, danach im Browser-Cache). */
  async start(onStatus) {
    if (this.worker) return;
    onStatus?.('Texterkennung wird geladen (beim ersten Mal dauert das etwas) …');
    if (!globalThis.Tesseract) await OcrEngine.loadScript();
    this.worker = await Tesseract.createWorker(this.language);
  }

  static loadScript() {
    return new Promise((resolve, reject) => {
      const script = Utils.element('script', { src: OcrEngine.SCRIPT });
      script.onload = resolve;
      script.onerror = () => reject(new Error('Die Texterkennung konnte nicht geladen werden (keine Internetverbindung?)'));
      document.head.append(script);
    });
  }

  /** Erkennt den Text eines Bildes (Canvas). Liefert Zeilen und die mittlere Erkennungssicherheit in Prozent. */
  async recognize(canvas) {
    const { data } = await this.worker.recognize(canvas);
    const lines = data.text.split(/\r?\n/).map(text => text.trim()).filter(Boolean);
    return { lines, confidence: data.confidence };
  }

  async stop() {
    await this.worker?.terminate();
    this.worker = null;
  }
}
