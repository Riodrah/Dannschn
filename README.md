# Dannschn – Spielleiter-App

Eine Handy-App (Web-App / PWA) aus reinem HTML, CSS und JavaScript für Pen-&-Paper-Runden.

## Funktionen

- **Kampf**: Initiative würfeln oder von Hand eintragen, automatische Reihenfolge,
  „Nächster Zug“ mit Rundenzähler, aktiver Teilnehmer wird hervorgehoben
- **Lebensbalken** für bis zu 4 Spieler und beliebig viele Gegner
  (grün → gelb → rot, temporäre LP, Schnelltasten ± und Direkteingabe)
- **Gegner** hinzufügen (auch mehrere auf einmal: „Goblin 1, 2, 3“), werden als Vorlage gemerkt
- **Charakterbögen**: Name, Klasse, Stufe, RK, LP, Initiative-Bonus, 6 Attribute mit Modifikator,
  Zustände und Notizen
- **Regler**: Spieleranzahl, LP-Schrittweite, Schriftgröße, Warnschwelle, helles Design u. a.
- **Speichert automatisch** auf dem Gerät; Export/Import als Datei zur Sicherung
- Funktioniert offline und lässt sich zum Startbildschirm hinzufügen (Vollbild, Zurück-Taste schließt die App nicht)
- **Mehrspieler**: Der Spielleiter tippt unter „Mein Held“ auf *Spiel hosten* und bekommt einen 4-stelligen Code.
  Bis zu 4 Spieler treten mit Name + Code bei, der Spielleiter weist jedem einen Charakter zu.
  Spieler sehen unter „Mein Held“ nur ihren eigenen Charakter und den Kampf zum Anschauen.
  Die Geräte finden sich über mehrere öffentliche Relais gleichzeitig und verbinden sich dann direkt
  (Peer-to-Peer über [Trystero](https://github.com/dmotz/trystero)); dafür braucht es Internet,
  und die App des Spielleiters muss während des Spiels offen bleiben.

## Aufs Handy bringen

1. Auf GitHub: *Settings → Pages → Branch `main` / `(root)` → Save*
2. Nach etwa einer Minute ist die App unter `https://riodrah.github.io/Dannschn/` erreichbar
3. Am Handy öffnen → Browsermenü → **„Zum Startbildschirm hinzufügen“**

## Dateien

| Datei | Zweck |
|---|---|
| `index.html` | Grundgerüst der Seite |
| `style.css` | Aussehen |
| `app.js` | Die gesamte Logik |
| `manifest.webmanifest`, `icon*.png`, `icon.svg` | App-Name und Symbol |
| `sw.js` | Offline-Unterstützung |
