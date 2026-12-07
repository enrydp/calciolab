# ⚽ Calcio Lab

**Calcio Lab** è una web app in italiano per un gruppo privato di amici che scommettono responsabilmente sul calcio presso bookmaker con licenza ADM.

> **Disclaimer importante:** Calcio Lab **NON** accetta, gestisce o trasferisce denaro e **NON** piazza scommesse. È esclusivamente uno strumento privato di analisi statistica, registro personale e classifica di gruppo.

---

## Funzionalità Principali

- **Accesso Privato su Invito**: autenticazione con solo **nome utente e password** (JWT + hashing `scrypt`, nessuna email richiesta). Al primo avvio il primo utente registrato diventa automaticamente Amministratore e può generare/revocare codici invito per gli amici.
- **Dati Reali con Cache (15 min)**:
  - Quote live da **The Odds API** (`THE_ODDS_API_KEY` in `.env`) con confronto multi-bookmaker e miglior quota evidenziata.
  - Statistiche squadre e risultati da **football-data.org** (`FOOTBALL_DATA_API_KEY`) o **API-Football** (`API_FOOTBALL_KEY`).
  - Aggiornamento automatico ogni 15 minuti con cache su database e tracciamento chiamate residue.
  - **Modalità Demo inclusa**: senza chiavi API, l'app si avvia subito con un dataset realistico (Serie A, Premier League, La Liga, Bundesliga + 2 stagioni storiche per il backtest).
- **Analisi Statistica**:
  - **Modello Poisson (con correzione Dixon-Coles)** per 1X2, Over/Under 2.5, Gol/NoGol e risultati esatti.
  - **Rimozione margine (De-Vig)** del bookmaker e consenso fair di mercato.
  - **Value Bet** (`probabilità modello × miglior quota > 1`) con edge % e livello di fiducia (`Alto`, `Medio`, `Basso`).
  - **Backtest walk-forward** su stagioni passate senza data leakage (Accuracy, Brier Score, Log-Loss, ROI simulato, Max Drawdown, curva di equity).
  - **Radar Movimento Quote**: rilevazione automatica di quote in calo (*dropping*) e in rialzo (*drifting*) con grafici storici.
- **Registro Personale & CLV**:
  - Inserimento manuale delle giocate (partita, mercato, quota, stake, bookmaker ADM, esito).
  - Statistiche personali complete: ROI, Win Rate, Profitto/Perdita, andamento nel tempo, rendimento per campionato e per mercato.
  - **Closing Line Value (CLV)** automatico e manuale per verificare se le giocate battono la quota di chiusura.
- **Gruppo & Notifiche**:
  - Classifica del gruppo per ROI, profitto, serie di vincite e CLV.
  - **Bacheca Pre-Match** per condividere giocate solo prima del calcio d'inizio, con reazioni emoji e commenti.
  - Notifiche in-app, **Push Browser** e **Telegram Bot** per le nuove value bet.
- **Assistente & Consigli AI (API Key configurabile da Impostazioni o `.env`)**:
  - Generatore **Consigli Giocate AI** (Singole o Multipla) con profilo di rischio (*Prudente / Bilanciato / Aggressivo*), stake calcolato con Kelly frazionario e salvataggio rapido nel Registro.
  - Recupera notizie recenti (infortuni, squalifiche, formazioni) via RSS da fonti affidabili (Sky Sport, Gazzetta, Football Italia, BBC Sport) e le riassume in **massimo 5 righe** citando sempre fonte e data (con cache per partita).
  - Chat in italiano su partite, consigli di giornata, quote e statistiche del gruppo.
  - Inserimento rapido giocate da testo o foto schedina con **conferma manuale obbligatoria** prima del salvataggio.
  - Limite giornaliero di chiamate AI configurabile dalle Impostazioni (`AI_DAILY_LIMIT`).

---

## Avvio Rapido

### 1. Avvio rapido (Windows)
Fai doppio clic su `start.bat` (oppure esegui `start.ps1`) per avviare contemporaneamente Backend e Frontend e aprire `http://localhost:5173`.

### 2. Configura il primo account e le API Key
- Al primo avvio crea il tuo account **Amministratore** inserendo solo **nome utente e password** (nessun account demo pre-caricato, nessuna email richiesta).
- Vai in **Gruppo & Bacheca → Impostazioni & API Key** per inserire direttamente dall'interfaccia le chiavi opzionali (`GEMINI_API_KEY`, `OPENROUTER_API_KEY` solo modelli free, `DEEPSEEK_API_KEY`, `OPENAI_API_KEY`, `THE_ODDS_API_KEY`, `FOOTBALL_DATA_API_KEY`, `API_FOOTBALL_KEY`) e gestire i codici invito del gruppo.
- In alternativa puoi comunque configurarle nel file `.env` (copiando `.env.example`).

### 3. Avvio manuale Backend & Frontend
```powershell
# Backend (FastAPI)
cd backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --port 8000

# Frontend (React + Vite)
cd frontend
npm run dev
```
