# Dokumentenvergleich

Vergleicht zwei Dokumente direkt im Browser. Die Dateien werden nicht hochgeladen.
Nur die zwei Programmbibliotheken (JSZip, pdf.js) werden von cdn.jsdelivr.net geladen.

## Auf GitHub Pages veröffentlichen
1. Neues Repository anlegen, z. B. `dokumentenvergleich`.
2. „Add file“ → „Upload files“: `index.html`, `README.md` sowie die Ordner `css` und `js` hineinziehen, dann „Commit changes“.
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

## Aufbau
| Datei | Aufgabe |
|---|---|
| `js/utils.js` | Hilfsfunktionen |
| `js/readers-office.js` | Dokumentmodell, Leser für XLSX, DOCX, PPTX |
| `js/readers-other.js` | Leser für PDF, CSV, Text |
| `js/diff.js` | Vergleichsalgorithmus |
| `js/comparer.js` | Vergleich von Text, Tabellen, Objekten |
| `js/visual.js` | Optischer PDF-Vergleich |
| `js/report.js` | Übersicht, Details, Export |
| `js/app.js` | Ablaufsteuerung |
