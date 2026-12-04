'use strict';

/** Steuert die Oberfläche und den Ablauf eines Vergleichs. */
class App {
  constructor() {
    this.files = [null, null];
    this.run = 0;   // verhindert, dass veraltete Ergebnisse angezeigt werden
    this.zones = ['dropA', 'dropB'].map(id => document.getElementById(id));
    this.button = document.getElementById('btnCompare');
    this.status = document.getElementById('status');
    this.output = document.getElementById('result');
    this.report = new ReportView(this.output);
    this.bindEvents();
  }

  bindEvents() {
    this.zones.forEach((zone, i) => {
      zone.querySelector('input').addEventListener('change', e => {
        if (e.target.files[0]) this.setFile(i, e.target.files[0]);
        e.target.value = '';
      });
      zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('over'); });
      zone.addEventListener('dragleave', () => zone.classList.remove('over'));
      zone.addEventListener('drop', e => {
        e.preventDefault();
        zone.classList.remove('over');
        const dropped = e.dataTransfer.files;
        // Zwei Dateien gleichzeitig füllen beide Felder
        if (dropped.length === 2) { this.setFile(0, dropped[0]); this.setFile(1, dropped[1]); }
        else if (dropped[0]) this.setFile(i, dropped[0]);
      });
    });
    // Daneben fallengelassene Dateien nicht im Browser öffnen
    for (const type of ['dragover', 'drop']) window.addEventListener(type, e => e.preventDefault());
    this.button.addEventListener('click', () => this.compare());
    document.getElementById('btnSwap').addEventListener('click', () => {
      const [a, b] = this.files;
      this.setFile(0, b); this.setFile(1, a);
    });
  }

  setFile(index, file) {
    this.files[index] = file;
    const zone = this.zones[index];
    zone.classList.toggle('filled', Boolean(file));
    zone.querySelector('.filename').textContent = file ? file.name : 'Hierher ziehen oder klicken';
    this.run++;
    this.output.replaceChildren();
    this.status.textContent = '';
    this.button.disabled = !this.files.every(Boolean);
  }

  readOptions() {
    const checked = id => document.getElementById(id).checked;
    return {
      ignoreSpace: checked('optSpace'), ignoreCase: checked('optCase'),
      sentenceMode: checked('optSentence'), visual: checked('optVisual'),
      tolerance: Math.max(0, Number(document.getElementById('optTolerance').value) || 0)
    };
  }

  async load(file) {
    const buffer = await file.arrayBuffer();
    const extension = file.name.split('.').pop().toLowerCase();
    const data = {
      name: file.name, size: file.size, extension, buffer,
      hash: await Utils.sha256(buffer), model: null, error: null
    };
    const reader = ReaderFactory.create(extension);
    if (!reader) data.error = `Format „.${extension}“ wird inhaltlich nicht unterstützt.`;
    else {
      try { data.model = await reader.read(buffer); }
      catch (error) {
        console.error(error);
        data.error = error?.name === 'PasswordException'
          ? 'Die Datei ist passwortgeschützt.'
          : `Datei konnte nicht gelesen werden (${error.message}).`;
      }
    }
    return data;
  }

  async compare() {
    const run = ++this.run;
    const progress = text => { if (run === this.run) this.status.textContent = text; };
    this.button.disabled = true;
    this.output.replaceChildren();
    try {
      progress('Dateien werden gelesen …');
      const options = this.readOptions();
      const files = [await this.load(this.files[0]), await this.load(this.files[1])];
      progress('Inhalte werden verglichen …');
      const result = await this.buildResult(files, options, progress);
      if (run !== this.run) return;
      this.report.render(result);
      progress('');
    } catch (error) {
      console.error(error);
      progress(`Fehler beim Vergleich: ${error.message}`);
    } finally {
      this.button.disabled = !this.files.every(Boolean);
    }
  }

  async buildResult([a, b], options, progress) {
    const result = {
      files: [a, b], identicalBytes: Utils.sameBytes(a.buffer, b.buffer),
      contentChecked: false, critical: false,
      sections: [], notes: [], unchecked: [], info: [], visual: null
    };
    [a, b].forEach((f, i) => { if (f.error) result.unchecked.push(`Datei ${'AB'[i]}: ${f.error}`); });
    if (!a.model || !b.model) return result;

    // Bei verschiedenen Formaten (außer Tabelle/Tabelle) automatisch satzweise vergleichen
    const hasTable = m => m.sections.some(s => s.type === 'table');
    const mixed = a.extension !== b.extension && !(hasTable(a.model) && hasTable(b.model));
    const comparer = new DocumentComparer({ ...options, sentenceMode: options.sentenceMode || mixed });

    result.contentChecked = true;
    result.sections = comparer.compare(a.model, b.model);
    result.notes = comparer.notes;
    result.info = comparer.compareInfo(a.model.info, b.model.info);
    const objects = comparer.compareObjects(a.model.objects, b.model.objects);
    if (objects) result.sections.push(objects);

    const unchecked = new Set(result.unchecked);
    for (const f of [a, b]) f.model.unchecked.forEach(t => unchecked.add(t));
    if (mixed) unchecked.add('Verschiedene Dateiformate: Verglichen werden nur die auslesbaren Inhalte.');
    await this.checkPdf(a.model, b.model, options, result, unchecked, progress);

    // Ohne jeden auslesbaren Inhalt darf keine Gleichheit behauptet werden
    const nothing = !result.sections.some(s => s.rows.length) && !result.visual;
    if (nothing) { result.critical = true; unchecked.add('Es wurden keine vergleichbaren Inhalte gefunden.'); }
    result.unchecked = [...unchecked];
    return result;
  }

  async checkPdf(a, b, options, result, unchecked, progress) {
    if (a.pdf && b.pdf && options.visual) {
      try {
        result.visual = await new VisualComparer().compare(a.pdf, b.pdf, progress);
        if (result.visual.skipped) {
          result.critical = true;
          unchecked.add(`Optischer Vergleich: ${result.visual.skipped} Seiten über dem Limit von ${VisualComparer.MAX_PAGES} wurden nicht geprüft.`);
        }
      } catch (error) {
        console.error(error);
        result.critical = true;
        unchecked.add(`Der optische Vergleich ist fehlgeschlagen (${error.message}).`);
      }
    } else if (a.pdf || b.pdf) {
      unchecked.add('PDF: Bilder, Grafiken, Unterschriften und Layout wurden nicht optisch verglichen.');
    }
    // Seiten ohne Text (meist Scans) sind nur optisch prüfbar
    for (const [label, model] of [['A', a], ['B', b]]) {
      if (!model.emptyPages?.length) continue;
      const covered = result.visual && !result.visual.skipped;
      if (!covered) result.critical = true;
      unchecked.add(`Datei ${label}, Seite ${model.emptyPages.join(', ')}: kein auslesbarer Text (z. B. Scan). ` +
        (covered ? 'Nur optisch verglichen.' : 'Inhalt wurde nicht geprüft.'));
    }
  }
}

// Global erreichbar, damit der Stapel-Bereich Dateien zum Vergleich übergeben kann
window.compareApp = new App();
