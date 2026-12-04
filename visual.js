'use strict';

/** Vergleicht PDF-Seiten Bildpunkt für Bildpunkt. */
class VisualComparer {
  static MAX_PAGES = 100;

  async compare(pdfA, pdfB, onProgress) {
    const total = Math.max(pdfA.numPages, pdfB.numPages);
    const checked = Math.min(total, VisualComparer.MAX_PAGES);
    const pages = [];
    for (let n = 1; n <= checked; n++) {
      onProgress(`Optischer Vergleich: Seite ${n} von ${checked} …`);
      if (n > pdfA.numPages) { pages.push({ number: n, type: 'onlyB' }); continue; }
      if (n > pdfB.numPages) { pages.push({ number: n, type: 'onlyA' }); continue; }
      const a = await this.render(pdfA, n), b = await this.render(pdfB, n);
      pages.push({ number: n, ...this.diff(a, b) });
    }
    return { pages, skipped: total - checked };
  }

  /** Seite als Bild. Standard ca. 110 dpi; die Texterkennung verlangt mehr (maxScale 3). */
  async render(pdf, number, maxScale = 1.5, maxPixels = 3000000) {
    const page = await pdf.getPage(number);
    const base = page.getViewport({ scale: 1 });
    // Bei großen Plänen begrenzt (Speicher auf dem Smartphone)
    const scale = Math.min(maxScale, Math.sqrt(maxPixels / (base.width * base.height)));
    const viewport = page.getViewport({ scale });
    const canvas = Utils.element('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: context, viewport }).promise;
    return canvas;
  }

  diff(a, b) {
    const width = Math.max(a.width, b.width), height = Math.max(a.height, b.height);
    const pixels = canvas => {
      const full = Utils.element('canvas');
      full.width = width; full.height = height;
      const context = full.getContext('2d', { willReadFrequently: true });
      context.fillStyle = '#fff';
      context.fillRect(0, 0, width, height);
      context.drawImage(canvas, 0, 0);
      return context.getImageData(0, 0, width, height);
    };
    const x = pixels(a).data, y = pixels(b).data;
    const output = new ImageData(width, height);
    let different = 0;
    for (let i = 0; i < x.length; i += 4) {
      const delta = Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2]));
      const changed = delta > 24;           // kleine Kantenglättungs-Abweichungen ignorieren
      if (changed) different++;
      const grey = 190 + (x[i] + x[i + 1] + x[i + 2]) / 12;
      output.data[i] = changed ? 220 : grey;
      output.data[i + 1] = changed ? 0 : grey;
      output.data[i + 2] = changed ? 90 : grey;
      output.data[i + 3] = 255;
    }
    const sizeDiffers = a.width !== b.width || a.height !== b.height;
    if (!different && !sizeDiffers) return { type: 'equal' };

    const marked = Utils.element('canvas');
    marked.width = width; marked.height = height;
    marked.getContext('2d').putImageData(output, 0, 0);
    return {
      type: 'changed', share: different / (width * height), sizeDiffers,
      images: [this.shrink(a), this.shrink(b), this.shrink(marked)]
    };
  }

  /** Verkleinerte Kopie für die Anzeige. */
  shrink(canvas) {
    const factor = Math.min(1, 700 / canvas.width);
    const small = Utils.element('canvas');
    small.width = Math.round(canvas.width * factor);
    small.height = Math.round(canvas.height * factor);
    small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
    return small;
  }
}
