'use strict';

/** Rechtsformen (Teil eines regulären Ausdrucks). Groß-/Kleinschreibung zählt, damit Wörter wie „ag“ oder „se“ nicht passen. */
const LEGAL_FORMS = String.raw`GmbH\s*&\s*Co\.?\s*KGaA|GmbH\s*&\s*Co\.?\s*KG|GmbH|GMBH|mbH|AG|KGaA|KG|OHG|UG(?:\s*\(haftungsbeschränkt\))?|e\.\s?K\.|e\.\s?V\.|GbR|SE|eG|Ltd\.?|Inc\.?|LLC|S\.A\.|B\.V\.|PartG(?:\s?mbB)?`;

/**
 * Liest Datum, Firma und Thema aus den Textzeilen eines Dokuments.
 * Das sind Vorschläge nach Faustregeln, keine Gewissheit: Jedes Feld enthält Wert, Sicherheit
 * ('hoch' | 'mittel' | 'niedrig') und einen Hinweis, woher der Wert stammt.
 */
class MetadataExtractor {
  static MONTHS = {
    januar: 1, jan: 1, februar: 2, feb: 2, märz: 3, maerz: 3, mär: 3, april: 4, apr: 4, mai: 5, juni: 6, jun: 6,
    juli: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9, oktober: 10, okt: 10, november: 11, nov: 11,
    dezember: 12, dez: 12
  };

  // Datumsformen: 03.12.2026 / 3.12.26, „3. Dezember 2026“, 2026-12-03
  static DATE_PATTERNS = [
    { re: /(?<![\d.])(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4}|\d{2})(?!\d)/g,
      read: m => [MetadataExtractor.fullYear(+m[3]), +m[2], +m[1]] },
    { re: /(?<!\d)(\d{1,2})\.?\s+([A-Za-zÄÖÜäöüß]{3,9})\.?\s+(\d{4})(?!\d)/g,
      read: m => [+m[3], MetadataExtractor.MONTHS[m[2].toLowerCase()] ?? 0, +m[1]] },
    { re: /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g, read: m => [+m[1], +m[2], +m[3]] }
  ];
  static DATE_LABEL = /datum|ausgestellt|\bdate\b|\bvom\b|,\s*den\b|\bam\b/i;
  static DATE_STRONG_LABEL = /rechnungs?datum|belegdatum|ausstellungsdatum|rechnung vom|bescheid vom/i;
  static DATE_NEGATIVE = /fällig|zahlbar|zahlungsziel|zahlung bis|spätestens|bis zum|\bbis\b|lieferdatum|leistungsdatum|leistungszeitraum|lieferung|geboren|geburt|gültig|frist|ablauf|laufzeit|zeitraum|stichtag|kündigung zum|termin|skonto|\bzum\b/i;

  // Dokumentarten (Wortende); davor darf ein Wortanfang stehen: „Nebenkostenabrechnung“, „Schlussrechnung“
  static TYPE_STEMS = ['rechnung', 'gutschrift', 'mahnung', 'zahlungserinnerung', 'angebot', 'auftragsbestätigung', 'bestellung',
    'lieferschein', 'kostenvoranschlag', 'vertrag', 'kündigung', 'bescheid', 'kontoauszug', 'abrechnung', 'versicherungsschein',
    'police', 'bescheinigung', 'protokoll', 'gutachten', 'zeugnis', 'quittung', 'beleg', 'bestätigung', 'antrag', 'einladung',
    'vereinbarung', 'nachweis', 'reklamation', 'storno'];
  static TYPE_REGEX = new RegExp(`(?<!\\p{L})(\\p{L}*(?:${this.TYPE_STEMS.join('|')}))(?!\\p{L})`, 'giu');

  // Nummern: „Rechnungsnummer: RE-2026-0042“, „Angebot Nr. A-1001“, „Aktenzeichen 123/45“
  static NUMBER_REGEX = /(?<!\p{L})((?:rechnungs?|angebots?|auftrags?|bestell|liefer(?:schein)?|vertrags?|beleg|gutschrifts?|mahn|kunden|projekt)[-\s]*(?:nummer|nr)\.?|aktenzeichen|az\.)\s*[:.#]?\s*([A-Z0-9ÄÖÜ][A-Za-z0-9\-/_.]{2,24})/giu;

  static COMPANY_STOP = /^(von|an|bei|für|fuer|durch|firma|absender|rechnung|angebot|from|to|c\/o|herr|frau|z\.?hd\.?|die|der|das|ein|eine|ihre|ihr|unsere|unser|vom|mit|im|in)$/i;
  static TOPIC_STOP = /^(der|die|das|des|dem|den|ein|eine|einer|eines|zum|zur|zu|von|vom|und|für|ihr|ihre|ihres|ihrer|ihren|im|in|am|an|auf|mit|bei|betreff|betr)$/i;
  static FREEMAIL = /^(gmail|gmx|web|t-online|outlook|yahoo|hotmail|icloud|freenet|online|live|mail|protonmail|googlemail|msn)$/i;

  /** ownNames: eigene Firmen-/Personennamen, die nie als Firma vorgeschlagen werden. */
  constructor(ownNames = []) {
    this.ownNames = ownNames.map(n => n.trim().toLowerCase()).filter(Boolean);
    this.today = new Date();
  }

  static fullYear(value) {
    if (value >= 100) return value;
    return value <= (new Date().getFullYear() % 100) + 1 ? 2000 + value : 1900 + value;
  }

  /** Liefert { date, company, topic } für einen Eintrag des BatchExtractor. */
  extract(item) {
    const lines = this.indexLines(item.lines);
    const result = { date: this.findDate(lines, item), company: this.findCompany(lines), topic: this.findTopic(lines) };
    if (item.ocrUsed) {
      // OCR macht Lesefehler: auch „sichere“ Werte nur als „mittel“ einstufen
      for (const field of Object.values(result)) {
        if (!field.value) continue;
        field.hint += ' (aus OCR-Text)';
        if (field.confidence === 'hoch') field.confidence = 'mittel';
      }
    }
    return result;
  }

  /** Ergänzt Position innerhalb der Seite (idx) und Abstand zum Seitenende (fromEnd). */
  indexLines(lines) {
    const total = new Map(), seen = new Map();
    for (const l of lines) total.set(l.page, (total.get(l.page) ?? 0) + 1);
    return lines.map(l => {
      const idx = seen.get(l.page) ?? 0;
      seen.set(l.page, idx + 1);
      return { ...l, idx, fromEnd: total.get(l.page) - idx };
    });
  }

  /* ---------- Datum ---------- */

  datesIn(text) {
    const found = [];
    for (const { re, read } of MetadataExtractor.DATE_PATTERNS) {
      for (const m of text.matchAll(re)) {
        const [y, mo, d] = read(m);
        const date = new Date(y, mo - 1, d);
        const valid = date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d;
        const plausible = y >= 1990 && date <= new Date(this.today.getTime() + 31 * 86400000);
        if (valid && plausible) found.push({ y, mo, d, start: m.index, end: m.index + m[0].length });
      }
    }
    return found.sort((a, b) => a.start - b.start);
  }

  findDate(lines, item) {
    const candidates = [];
    let previous = '';
    for (const line of lines) {
      if (line.page > 2) break;   // nur die ersten beiden Seiten
      let from = 0;
      for (const date of this.datesIn(line.text)) {
        // Wortlaut vor dem Datum (bis zum vorigen Datum); steht das Datum allein, zählt die Zeile davor
        const context = line.text.slice(from, date.start) || previous.slice(-40);
        from = date.end;
        let score = 10;
        if (line.page === 1) score += Math.max(0, 15 - Math.floor(line.idx / 3));
        if (MetadataExtractor.DATE_LABEL.test(context)) score += 30;
        if (MetadataExtractor.DATE_STRONG_LABEL.test(context)) score += 10;
        if (MetadataExtractor.DATE_NEGATIVE.test(context)) score -= 40;
        candidates.push({ ...date, score, order: candidates.length, page: line.page });
      }
      previous = line.text;
    }
    candidates.sort((a, b) => b.score - a.score || a.order - b.order);
    const best = candidates[0];
    if (!best) {
      const d = new Date(item.modified);
      return { value: this.format(d.getFullYear(), d.getMonth() + 1, d.getDate()), confidence: 'niedrig',
        hint: 'Kein Datum im Text gefunden, Änderungsdatum der Datei eingesetzt' };
    }
    const shown = `${String(best.d).padStart(2, '0')}.${String(best.mo).padStart(2, '0')}.${best.y}`;
    return { value: this.format(best.y, best.mo, best.d), hint: `Datum im Text: ${shown} (Seite ${best.page})`,
      confidence: best.score >= 40 ? 'hoch' : best.score >= 10 ? 'mittel' : 'niedrig' };
  }

  format(year, month, day) {
    return [year % 100, month, day].map(n => String(n).padStart(2, '0')).join('');
  }

  /* ---------- Firma ---------- */

  /** „Mustermann Bau GmbH“ aus einem Textstück: bis zu sechs Wörter vor der Rechtsform. */
  companyIn(segment) {
    const match = new RegExp(`(^|[^\\p{L}\\p{N}])(${LEGAL_FORMS})(?![\\p{L}\\p{N}])`, 'u').exec(segment);
    if (!match) return null;
    const words = segment.slice(0, match.index + match[1].length).split(/\s+/).filter(Boolean);
    const take = [];
    for (let i = words.length - 1; i >= 0 && take.length < 6; i--) {
      // Beschriftung, Komma oder Postleitzahl beenden den Namen
      if (/[:;,|·•]$/.test(words[i]) || /^\d{5}$/.test(words[i]) || MetadataExtractor.COMPANY_STOP.test(words[i])) break;
      take.unshift(words[i]);
    }
    if (!take.length) return null;
    return `${take.join(' ')} ${match[2]}`.replace(/^[^\p{L}\p{N}]+/u, '').trim();
  }

  isOwn(name) {
    const lower = name.toLowerCase();
    return this.ownNames.some(own => lower.includes(own));
  }

  findCompany(lines) {
    const first = lines[0]?.page, last = lines.at(-1)?.page;
    const found = new Map();   // vereinfachter Name → { name, score }
    for (const line of lines) {
      const inHeader = line.page === first && line.idx < 30;
      const inFooter = (line.page === first || line.page === last) && line.fromEnd <= 12;
      if ((!inHeader && !inFooter) || line.text.length > 140) continue;
      // Absenderzeile: „Name · Straße · 12345 Ort“
      const sender = /[·•|]|\s[-–:]\s/.test(line.text) && /(?<!\d)\d{5}(?!\d)/.test(line.text);   // OCR liest „·“ oft als „-“ oder „:“
      const footerWords = /IBAN|USt|HRB|Steuernummer|Geschäftsführ|Amtsgericht/i.test(line.text);
      for (const segment of line.text.split(/\s*[·•|]\s*|\s+[–—]\s+/)) {
        const name = this.companyIn(segment);
        if (!name || this.isOwn(name)) continue;
        let score = 0;
        if (inHeader) score += 20 + (line.idx < 8 ? 15 : 0);
        if (inFooter) score += 10;
        if (sender) score += 25;
        if (footerWords) score += 5;
        const key = name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
        const known = found.get(key);
        if (known) known.score = Math.max(known.score, score) + 5;   // mehrfaches Vorkommen stärkt den Treffer
        else found.set(key, { name, score });
      }
    }
    const ranked = [...found.values()].sort((a, b) => b.score - a.score);
    const candidates = ranked.slice(0, 5).map(c => c.name);
    if (ranked.length)
      return { value: ranked[0].name, candidates, confidence: ranked[0].score >= 45 ? 'hoch' : 'mittel',
        hint: 'Firmenname mit Rechtsform im Briefkopf bzw. in der Fußzeile' };

    // Ersatz 1: Internet- oder E-Mail-Adresse der Firma
    for (const line of lines.slice(0, 80)) {
      const match = /(?:https?:\/\/)?(?:www\.)?([a-z0-9][a-z0-9-]{2,30})\.(?:de|com|net|org|eu|at|ch|info)\b/i.exec(line.text);
      if (match && !MetadataExtractor.FREEMAIL.test(match[1]) && !this.isOwn(match[1])) {
        const name = match[1].split('-').map(w => w[0].toUpperCase() + w.slice(1)).join('-');
        return { value: name, candidates: [name], confidence: 'niedrig', hint: `Aus der Internetadresse „${match[0]}“` };
      }
    }
    // Ersatz 2: erste kurze Zeile der ersten Seite
    const top = lines.find(l => l.page === first && l.text.length >= 3 && l.text.length <= 40 && /\p{L}{3}/u.test(l.text) && !this.isOwn(l.text));
    if (top) return { value: top.text, candidates: [top.text], confidence: 'niedrig', hint: 'Erste Zeile des Dokuments (unsicher)' };
    return { value: '', candidates: [], confidence: 'niedrig', hint: 'Keine Firma gefunden' };
  }

  /* ---------- Thema ---------- */

  /** Dokumentart: Treffer möglichst weit oben, kurze Zeilen (Überschriften) bevorzugt. */
  findType(lines) {
    let best = null;
    for (const line of lines) {
      for (const m of line.text.matchAll(MetadataExtractor.TYPE_REGEX)) {
        const score = 100 - line.idx * 2 + (line.text.length <= 50 ? 5 : 0);
        if (!best || score > best.score) best = { word: m[1], score };
      }
    }
    if (!best) return null;
    const word = best.word === best.word.toUpperCase() ? best.word.toLowerCase() : best.word;
    return word[0].toUpperCase() + word.slice(1);
  }

  /** Nummer zur Dokumentart; Kunden- und Projektnummern nur, wenn nichts Besseres da ist. */
  findNumber(lines, type) {
    const wanted = type?.toLowerCase().slice(0, 5);
    let best = null;
    for (const line of lines.filter(l => l.page <= 2)) {
      for (const m of line.text.matchAll(MetadataExtractor.NUMBER_REGEX)) {
        if (!/\d/.test(m[2])) continue;
        const label = m[1].toLowerCase();
        const rank = wanted && label.startsWith(wanted) ? 0 : /^(kunden|projekt)/.test(label) ? 2 : 1;
        if (!best || rank < best.rank) best = { rank, value: m[2].replace(/[.\-/_]+$/, '').replace(/\//g, '-') };
      }
    }
    return best?.value ?? null;
  }

  /** Zeile „Betreff: …“ in gekürzter Form (wenige Wörter, ohne Füllwörter und Datumsangaben). */
  findSubject(lines) {
    for (const line of lines.filter(l => l.page === lines[0].page && l.idx < 40)) {
      const match = /^(?:betreff|betr\.?)\s*[:.]?\s*(\S.{3,139})$/iu.exec(line.text);
      if (!match) continue;
      const words = match[1].split(/\s+/)
        .filter(w => !MetadataExtractor.TOPIC_STOP.test(w) && !/^\d{1,2}\.\d{1,2}\.(\d{2}|\d{4})$/.test(w));
      return words.slice(0, 4).join(' ');
    }
    return null;
  }

  findTopic(lines) {
    if (!lines.length) return { value: '', confidence: 'niedrig', hint: 'Kein Text gefunden' };
    const first = lines[0].page;
    const header = lines.filter(l => l.page === first && l.idx < 40);
    const type = this.findType(header) ?? this.findType(lines.filter(l => l.page <= first + 1).slice(0, 120));
    const number = this.findNumber(lines, type);
    const subject = this.findSubject(lines);

    if (type && number) return { value: `${type}-${number}`, confidence: 'hoch', hint: `Dokumentart „${type}“ mit Nummer ${number}` };
    if (subject) return { value: subject, confidence: 'mittel', hint: `Aus der Betreffzeile${type ? ` (Dokumentart: ${type})` : ''}` };
    if (type) return { value: type, confidence: 'mittel', hint: `Dokumentart „${type}“, keine Nummer gefunden` };
    return { value: '', confidence: 'niedrig', hint: 'Weder Dokumentart noch Betreff gefunden' };
  }
}

/** Baut Dateinamen nach dem Schema jjmmtt_firma_thema.endung. */
class FileNamer {
  static LEGAL_END = new RegExp(`\\s*(?:${LEGAL_FORMS})\\s*$`, 'u');

  /** Text für Dateinamen: nur Buchstaben, Ziffern und Bindestriche; am Wortende gekürzt. */
  static part(text, maxLength = 40) {
    const clean = text.normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
    if (clean.length <= maxLength) return clean;
    const cut = clean.slice(0, maxLength), end = cut.lastIndexOf('-');
    return end > 10 ? cut.slice(0, end) : cut;
  }

  static company(name, stripLegal) {
    const short = stripLegal ? name.replace(FileNamer.LEGAL_END, '') : name;
    return FileNamer.part(short || name, 30);
  }

  /** parts: { date: 'jjmmtt', company, topic }. Fehlende Teile werden durch Platzhalter ersetzt. */
  static compose({ date, company, topic }, ext, stripLegal) {
    return `${date || '000000'}_${FileNamer.company(company, stripLegal) || 'Unbekannt'}_${FileNamer.part(topic) || 'Dokument'}${ext}`;
  }

  /** Macht Namen eindeutig: bei Doppelungen wird -2, -3 … vor die Endung gesetzt. */
  static unique(name, used) {
    const dot = name.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    let candidate = name, n = 2;
    while (used.has(candidate.toLowerCase())) candidate = `${stem}-${n++}${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  }
}
