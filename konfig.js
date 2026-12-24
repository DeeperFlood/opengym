// Automatisch erzeugt von handy_bauen.py aus ranking/konfig.py – nicht von Hand ändern.
window.KONFIG = {
 "APP_VERSION": "1.6.0",
 "DATA_VERSION": 2,
 "TEAM_SIZE": 6,
 "MIN_TEAM": 4,
 "MAX_FIELDS": 4,
 "STRENGTH_PRIOR": 8.0,
 "LEVEL_START": {
  "schwach": 0.35,
  "normal": 0.5,
  "stark": 0.65
 },
 "GENDERS": [
  "w",
  "m",
  ""
 ],
 "MODES": {
  "ausgeglichen": {
   "label": "Möglichst ausgeglichen",
   "desc": "Die Stärke zählt am meisten; wer oft zusammen spielte, darf wieder zusammen.",
   "balance": 10.0,
   "gender": 3.0,
   "repeat": 0.3
  },
  "abwechslung": {
   "label": "Mehr Abwechslung",
   "desc": "Möglichst neue Mitspieler – die Teams bleiben trotzdem ungefähr gleich stark.",
   "balance": 4.0,
   "gender": 3.0,
   "repeat": 1.5
  }
 },
 "DEFAULT_MODE": "ausgeglichen",
 "PROPOSALS": 3,
 "REPEAT_SESSIONS": 10,
 "RESTARTS": 14,
 "ITERATIONS": 2500,
 "UNDO_STEPS": 30
};
