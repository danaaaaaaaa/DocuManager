'use strict';

/** Allgemeine Hilfsfunktionen. */
class Utils {
  /** SHA-256-Prüfsumme als Hex-Text (benötigt HTTPS oder localhost). */
  static async sha256(buffer) {
    if (!globalThis.crypto?.subtle) return null;
    const hash = await crypto.subtle.digest('SHA-256', buffer);
    return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
  }

  /** Byte-genauer Vergleich zweier ArrayBuffer. */
  static sameBytes(a, b) {
    if (a.byteLength !== b.byteLength) return false;
    const x = new Uint8Array(a), y = new Uint8Array(b);
    return x.every((value, i) => value === y[i]);
  }

  /** Text dekodieren: UTF-8/UTF-16, sonst Windows-1252 (häufig bei deutschen CSV-Dateien). */
  static decodeText(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { return new TextDecoder('windows-1252').decode(bytes); }
  }

  /** Spaltennummer (1 = A) in Buchstaben umwandeln. */
  static columnName(n) {
    let name = '';
    for (; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
    return name;
  }

  static columnNumber(letters) {
    return [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  }

  static formatSize(bytes) {
    return `${bytes.toLocaleString('de-DE')} Byte`;
  }

  /** CSV-Feld: Anführungszeichen verdoppeln, führende =, +, -, @ entschärfen (Excel würde sie als Formel ausführen). */
  static csvCell(value) {
    let text = String(value);
    if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+([.,]\d+)?$/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  }

  /** Startet den Download eines Blobs. */
  static download(blob, fileName) {
    const link = Utils.element('a', { href: URL.createObjectURL(blob), download: fileName });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  /** DOM-Element erzeugen. Texte werden nie als HTML interpretiert. */
  static element(tag, attributes = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    node.append(...children.filter(c => c !== null && c !== undefined));
    return node;
  }
}
