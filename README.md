# Dokumentenvergleich

Vergleicht zwei Dokumente direkt im Browser. Die Dateien werden nicht hochgeladen.
Nur die zwei Programmbibliotheken (JSZip, pdf.js) werden von cdn.jsdelivr.net geladen.

## Auf GitHub Pages veröffentlichen
1. Neues Repository anlegen, z. B. `dokumentenvergleich`.
2. „Add file“ → „Upload files“: alle Dateien dieses Ordners (`index.html`, `style.css`, `README.md` und alle `.js`-Dateien) hineinziehen. Es gibt keine Unterordner; einzelne Dateien lassen sich später durch erneutes Hochladen mit gleichem Namen ersetzen, dann „Commit changes“.
3. „Settings“ → „Pages“ → Source: „Deploy from a branch“, Branch `main`, Ordner `/ (root)` → „Save“.
4. Nach kurzer Zeit: `https://DEINNAME.github.io/dokumentenvergleich/`

## Was wird verglichen?
| Format | Inhalte |
|---|---|
| PDF | Text, Formularfelder, Kommentare, Links, Seiten optisch |
| XLSX/XLSM | Zellwerte, Formeln, Zahlenformate, Blätter, Ausblendungen, verbundene Zellen, Namen, Kommentare, Bilder, Makros |
| DOCX | Text, Kopf-/Fußzeilen, Fußnoten, Kommentare, Bilder |
| PPTX | Folientexte, Notizen, Bilder |
| CSV/TSV, Text | Zellen bzw. Zeilen |
| sonstige | nur bitgenau |

Nicht unterstützt: alte Formate `.doc`, `.xls`, `.ppt` (vorher neu speichern), Texterkennung (OCR).

## Grenzen
- „Keine Unterschiede“ gilt nur für die geprüften Inhalte. Nur „bitgenau identisch“ bedeutet vollständig gleich.
- Tabellen: Eingefügte Zeilen werden erkannt, eingefügte Spalten nicht (alle Zellen rechts davon weichen ab).
- Formeln werden relativ zu ihrer Zelle verglichen: `=B7*C7` in Zeile 7 und `=B8*C8` in Zeile 8 gelten nach einer eingefügten Zeile als gleich.
  Bezüge, die über die eingefügte Zeile hinweg zeigen (z. B. Summenbereiche), werden als abweichend gemeldet.
- PDF optisch: gleiche Seitennummern, maximal 100 Seiten.

## Reiter „Stapel: Duplikate & Umbenennen“
- Beliebig viele Dateien oder ganze Ordner hineinziehen, dann „Analysieren“.
- Duplikate in drei Stufen: Byte-Kopie, Text gleich (Datei anders), ähnlich (Schwelle einstellbar). Bei „ähnlich“ führt „Vergleichen“ in den Zwei-Dateien-Vergleich.
- Umbenennen nach `jjmmtt_firma_thema`: Datum, Firma und Thema werden aus dem Text gelesen, bei Scans und Bildern per OCR (Tesseract.js, wird beim ersten Mal nachgeladen). Alle Vorschläge sind bearbeitbar. Ergebnis: ZIP mit umbenannten Kopien plus `Umbenennung.csv`.
- „Eigene Firma“ in den Einstellungen eintragen, damit sie nie als Absender vorgeschlagen wird.

## Aufbau
| Datei | Aufgabe |
|---|---|
| `utils.js` | Hilfsfunktionen |
| `readers-office.js` | Dokumentmodell, Leser für XLSX, DOCX, PPTX |
| `readers-other.js` | Leser für PDF, CSV, Text |
| `diff.js` | Vergleichsalgorithmus |
| `comparer.js` | Vergleich von Text, Tabellen, Objekten |
| `visual.js` | Optischer PDF-Vergleich |
| `report.js` | Übersicht, Details, Export |
| `app.js` | Ablaufsteuerung (Vergleich) |
| `ocr.js` | Texterkennung (Tesseract.js) |
| `extractor.js` | Stapel: Datei einlesen, Text, OCR |
| `duplicates.js` | Stapel: Duplikaterkennung |
| `renamer.js` | Stapel: Datum/Firma/Thema erkennen, Dateinamen bauen |
| `batch-views.js` | Stapel: Anzeige der Duplikate und der Umbenennungstabelle |
| `batch.js` | Stapel: Ablaufsteuerung, Reiter |
