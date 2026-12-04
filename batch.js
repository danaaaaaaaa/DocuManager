'use strict';

/** Umschalter zwischen den Reitern „Vergleichen“ und „Stapel“. */
class TabBar {
  constructor() {
    this.tabs = { compare: ['tabCompare', 'viewCompare'], batch: ['tabBatch', 'viewBatch'] };
    for (const [name, [button]] of Object.entries(this.tabs))
      document.getElementById(button).addEventListener('click', () => this.show(name));
  }

  show(name) {
    for (const [key, [button, view]] of Object.entries(this.tabs)) {
      document.getElementById(button).classList.toggle('active', key === name);
      document.getElementById(view).hidden = key !== name;
    }
  }
}

/** Steuert den Stapel-Bereich: Dateien sammeln, analysieren, Ergebnisse anzeigen. */
class BatchApp {
  static HIDDEN_FILES = /^(\.|~\$|thumbs\.db$|desktop\.ini$)/i;
  static OWN_KEY = 'dokumentenvergleich.eigeneNamen';

  constructor() {
    this.tabs = new TabBar();
    this.files = [];
    this.run = 0;   // verhindert, dass veraltete Ergebnisse angezeigt werden
    this.$ = id => document.getElementById(id);
    this.button = this.$('btnBatchRun');
    this.output = this.$('batchResult');
    this.duplicates = new DuplicateView((a, b) => this.compareFiles(a, b));
    this.renames = new RenameView(text => this.setStatus(text));
    this.restoreSettings();
    this.bindEvents();
  }

  bindEvents() {
    const drop = this.$('batchDrop');
    this.$('batchInput').addEventListener('change', e => { this.add([...e.target.files]); e.target.value = ''; });
    this.$('batchFolder').addEventListener('change', e => { this.add([...e.target.files]); e.target.value = ''; });
    this.$('btnBatchFolder').addEventListener('click', () => this.$('batchFolder').click());
    this.$('btnBatchClear').addEventListener('click', () => this.clear());
    this.button.addEventListener('click', () => this.analyze());
    this.$('batchOwn').addEventListener('change', () => this.saveSettings());

    drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', async e => {
      e.preventDefault();
      drop.classList.remove('over');
      // Die Einträge müssen noch im Ereignis ausgelesen werden, erst danach darf asynchron gearbeitet werden
      const entries = [...e.dataTransfer.items].map(item => item.webkitGetAsEntry?.()).filter(Boolean);
      const plain = [...e.dataTransfer.files];
      this.add(entries.length ? await this.collect(entries) : plain);
    });
  }

  /** Dateien aus abgelegten Dateien und Ordnern einsammeln (Unterordner eingeschlossen). */
  async collect(entries) {
    const files = [];
    const walk = async entry => {
      if (entry.isFile) files.push(await new Promise((resolve, reject) => entry.file(resolve, reject)));
      else if (entry.isDirectory) {
        const reader = entry.createReader();
        // readEntries liefert nur Teilmengen: bis zur leeren Antwort wiederholen
        for (;;) {
          const part = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
          if (!part.length) break;
          for (const child of part) await walk(child);
        }
      }
    };
    for (const entry of entries) await walk(entry);
    return files;
  }

  add(files) {
    const known = new Set(this.files.map(f => `${f.name}|${f.size}|${f.lastModified}`));
    for (const file of files) {
      const key = `${file.name}|${file.size}|${file.lastModified}`;
      if (BatchApp.HIDDEN_FILES.test(file.name) || known.has(key)) continue;
      known.add(key);
      this.files.push(file);
    }
    this.updateSummary();
  }

  clear() {
    this.run++;   // laufende Analyse verwerfen
    this.files = [];
    this.output.replaceChildren();
    this.setStatus('');
    this.updateSummary();
  }

  updateSummary() {
    const megabytes = this.files.reduce((sum, f) => sum + f.size, 0) / 1048576;
    this.$('batchSummary').textContent = this.files.length
      ? `${this.files.length} Dateien, ${megabytes.toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB`
      : 'Noch keine Dateien';
    this.$('batchDrop').classList.toggle('filled', this.files.length > 0);
    this.button.disabled = !this.files.length;
  }

  setStatus(text) { this.$('batchStatus').textContent = text; }

  readOptions() {
    return {
      ocr: this.$('batchOcr').checked,
      ocrPages: Number(this.$('batchOcrPages').value),
      threshold: Number(this.$('batchThreshold').value) / 100,
      ownNames: this.$('batchOwn').value.split(/[,;\n]/).map(s => s.trim()).filter(Boolean)
    };
  }

  restoreSettings() {
    try { this.$('batchOwn').value = localStorage.getItem(BatchApp.OWN_KEY) ?? ''; } catch { /* ohne Speicher weiter */ }
  }

  saveSettings() {
    try { localStorage.setItem(BatchApp.OWN_KEY, this.$('batchOwn').value); } catch { /* ohne Speicher weiter */ }
  }

  /** Übergibt zwei Dateien an den Zwei-Dateien-Vergleich und startet ihn. */
  compareFiles(a, b) {
    window.compareApp.setFile(0, a);
    window.compareApp.setFile(1, b);
    this.tabs.show('compare');
    window.compareApp.compare();
  }

  async analyze() {
    const run = ++this.run;
    const progress = text => { if (run === this.run) this.setStatus(text); };
    const options = this.readOptions();
    this.saveSettings();
    this.button.disabled = true;
    this.output.replaceChildren();
    const ocr = new OcrEngine();
    try {
      const extractor = new BatchExtractor(options, ocr);
      const items = [];
      for (const [i, file] of this.files.entries()) {
        if (run !== this.run) return;
        progress(`Datei ${i + 1} von ${this.files.length}: ${file.name}`);
        items.push(await extractor.extract(file, text => progress(`Datei ${i + 1} von ${this.files.length}: ${text}`)));
      }
      progress('Duplikate werden gesucht …');
      const result = await new DuplicateFinder(options.threshold).find(items);
      progress('Namen werden ermittelt …');
      const rows = this.buildRows(items, options);
      if (run !== this.run) return;
      this.output.replaceChildren(this.duplicates.render(result, items), this.renames.render(rows));
      progress('');
    } catch (error) {
      console.error(error);
      progress(`Fehler bei der Analyse: ${error.message}`);
    } finally {
      await ocr.stop();
      if (run === this.run) this.button.disabled = !this.files.length;
    }
  }

  /** Namensvorschläge je Datei; unsichere Zeilen sind zunächst nicht ausgewählt. */
  buildRows(items, options) {
    const extractor = new MetadataExtractor(options.ownNames);
    return items.map(item => {
      const meta = extractor.extract(item);
      const sure = ['date', 'company', 'topic'].every(key => meta[key].confidence !== 'niedrig');
      return { item, ...meta, include: sure && !item.error };
    });
  }
}

new BatchApp();
