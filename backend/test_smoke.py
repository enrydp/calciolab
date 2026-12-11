import os
from pathlib import Path
from fastapi.testclient import TestClient

# Usa un database SQLite isolato per il test smoke così da verificare il primo avvio pulito
TEST_DB = Path(__file__).resolve().parent / "test_smoke_tmp.db"
if TEST_DB.exists():
    TEST_DB.unlink()
os.environ["DATABASE_URL"] = f"sqlite:///{TEST_DB.as_posix()}"

from app.main import app  # noqa: E402


def run_tests():
    try:
        with TestClient(app) as client:
            # 1. Health & bootstrap status (nessun utente demo!)
            r = client.get("/api/health")
            assert r.status_code == 200, r.text

            r_bs = client.get("/api/auth/bootstrap-status")
            assert r_bs.status_code == 200, r_bs.text
            assert r_bs.json()["has_users"] is False
            assert r_bs.json()["requires_invite"] is False

            # 2. Primo utente registrato solo con nome utente (senza email, senza invito) -> diventa Admin
            r = client.post(
                "/api/auth/register",
                json={
                    "username": "Enrico",
                    "password": "password123",
                    "favorite_bookmaker": "Snai",
                },
            )
            assert r.status_code == 200, r.text
            data = r.json()
            assert data["user"]["username"] == "Enrico"
            assert data["user"]["is_admin"] is True
            assert "email" not in data["user"]

            # Login con solo nome utente
            r_login = client.post(
                "/api/auth/login",
                json={"username": "enrico", "password": "password123"},
            )
            assert r_login.status_code == 200, r_login.text
            token = r_login.json()["access_token"]
            headers = {"Authorization": f"Bearer {token}"}

            # 3. Secondo utente: bootstrap ora richiede invito, rifiuta invito invalido
            r_bs2 = client.get("/api/auth/bootstrap-status")
            assert r_bs2.json()["has_users"] is True
            assert r_bs2.json()["requires_invite"] is True

            r_bad = client.post(
                "/api/auth/register",
                json={
                    "username": "Amico1",
                    "password": "password123",
                    "invite_code": "INVALIDO",
                },
            )
            assert r_bad.status_code == 400, r_bad.text

            # Crea un invito come admin e registra il secondo utente senza email
            r_inv = client.post("/api/auth/invites", headers=headers, json={"max_uses": 3, "expires_days": 7})
            assert r_inv.status_code == 200, r_inv.text
            inv_code = r_inv.json()["code"]

            r_u2 = client.post(
                "/api/auth/register",
                json={
                    "username": "Amico1",
                    "password": "password123",
                    "invite_code": inv_code,
                    "favorite_bookmaker": "Bet365",
                },
            )
            assert r_u2.status_code == 200, r_u2.text
            assert r_u2.json()["user"]["is_admin"] is False

            # 4. Salvataggio API Key nelle impostazioni e attivazione immediata + blocco OpenRouter solo free
            r_or_paid = client.patch(
                "/api/group/settings",
                headers=headers,
                json={"openrouter_api_key": "sk-or-v1-test-12345", "openrouter_model": "openai/gpt-4o"},
            )
            assert r_or_paid.status_code == 400, r_or_paid.text

            r_set_upd = client.patch(
                "/api/group/settings",
                headers=headers,
                json={
                    "gemini_api_key": "AIzaTestKey1234567890",
                    "gemini_model": "gemini-2.5-flash",
                    "openrouter_api_key": "sk-or-v1-test-12345",
                    "openrouter_model": "openrouter/free",
                    "deepseek_api_key": "sk-deepseek-test-12345",
                    "deepseek_model": "deepseek-chat",
                    "openai_api_key": "sk-openai-test-12345",
                    "openai_model": "gpt-4o-mini",
                    "ai_provider_preference": "auto",
                    "ai_daily_limit": 75,
                },
            )
            assert r_set_upd.status_code == 200, r_set_upd.text
            st_set = r_set_upd.json()
            assert st_set["gemini_configured"] is True
            assert st_set["openrouter_configured"] is True
            assert st_set["openrouter_model"] == "openrouter/free"
            assert st_set["deepseek_configured"] is True
            assert st_set["openai_configured"] is True
            # Priorità auto: Gemini -> OpenRouter -> DeepSeek -> OpenAI
            assert st_set["active_ai_provider"] == "gemini"
            assert "AIzaTestKey1234567890" not in str(st_set)  # mai restituita in chiaro
            assert "sk-or-v1-test-12345" not in str(st_set)
            assert "sk-deepseek-test-12345" not in str(st_set)

            # Senza Gemini, la priorità auto passa a OpenRouter (prima di DeepSeek e OpenAI)
            r_no_gem = client.patch(
                "/api/group/settings",
                headers=headers,
                json={"gemini_api_key": ""},
            )
            assert r_no_gem.status_code == 200, r_no_gem.text
            assert r_no_gem.json()["active_ai_provider"] == "openrouter"

            # Senza OpenRouter, passa a DeepSeek (prima di OpenAI)
            r_no_or = client.patch(
                "/api/group/settings",
                headers=headers,
                json={"openrouter_api_key": ""},
            )
            assert r_no_or.status_code == 200, r_no_or.text
            assert r_no_or.json()["active_ai_provider"] == "deepseek"

            # Ripristina Gemini + OpenRouter + DeepSeek con preferenza deepseek per i test successivi
            r_set_upd = client.patch(
                "/api/group/settings",
                headers=headers,
                json={
                    "gemini_api_key": "AIzaTestKey1234567890",
                    "openrouter_api_key": "sk-or-v1-test-12345",
                    "openrouter_model": "meta-llama/llama-3.3-70b-instruct:free",
                    "ai_provider_preference": "deepseek",
                },
            )
            assert r_set_upd.status_code == 200, r_set_upd.text
            st_set = r_set_upd.json()
            assert st_set["openrouter_model"] == "meta-llama/llama-3.3-70b-instruct:free"
            assert st_set["active_ai_provider"] == "deepseek"

            r_ai_st = client.get("/api/ai/status", headers=headers)
            assert r_ai_st.status_code == 200
            assert r_ai_st.json()["provider"] == "deepseek (gruppo)"
            assert r_ai_st.json()["scope"] == "gruppo"
            assert r_ai_st.json()["model"] == "deepseek-chat"
            assert r_ai_st.json()["daily_limit"] == 75

            r_kb = client.get("/api/group/settings/keybackup", headers=headers)
            assert r_kb.status_code == 200, r_kb.text
            assert r_kb.json()["keys"]["gemini_api_key"] == "AIzaTestKey1234567890"
            assert r_kb.json()["keys"]["openrouter_api_key"] == "sk-or-v1-test-12345"
            assert r_kb.json()["keys"]["deepseek_api_key"] == "sk-deepseek-test-12345"

            # 4b. Chiavi AI personali isolate per utente non-admin (Amico1)
            r_login2 = client.post(
                "/api/auth/login",
                json={"username": "Amico1", "password": "password123"},
            )
            assert r_login2.status_code == 200, r_login2.text
            headers_u2 = {"Authorization": f"Bearer {r_login2.json()['access_token']}"}

            # Amico1 NON può modificare le impostazioni/chiavi del gruppo
            r_forbid = client.patch(
                "/api/group/settings",
                headers=headers_u2,
                json={"deepseek_api_key": "sk-hack"},
            )
            assert r_forbid.status_code == 403, r_forbid.text

            # Senza chiavi personali, Amico1 eredita il fallback del gruppo
            r_u2_st0 = client.get("/api/ai/status", headers=headers_u2)
            assert r_u2_st0.status_code == 200
            assert r_u2_st0.json()["scope"] == "gruppo"
            assert r_u2_st0.json()["provider"] == "deepseek (gruppo)"

            # Amico1 non può salvare un modello OpenRouter a pagamento
            r_u2_paid = client.patch(
                "/api/ai/my-keys",
                headers=headers_u2,
                json={"openrouter_api_key": "sk-or-v1-amico1", "openrouter_model": "anthropic/claude-3.5-sonnet"},
            )
            assert r_u2_paid.status_code == 400, r_u2_paid.text

            # Amico1 inserisce una propria chiave personale Gemini + OpenRouter free + chiavi Dati Live (isolate dagli altri!)
            r_u2_mk = client.patch(
                "/api/ai/my-keys",
                headers=headers_u2,
                json={
                    "gemini_api_key": "AIzaAmico1PersonalKey999",
                    "gemini_model": "gemini-2.5-flash",
                    "openrouter_api_key": "sk-or-v1-amico1-free",
                    "openrouter_model": "openrouter/free",
                    "ai_provider_preference": "auto",
                    "the_odds_api_key": "odds_amico1_secret_123",
                    "football_data_api_key": "fd_amico1_secret_456",
                    "api_football_key": "apif_amico1_secret_789",
                },
            )
            assert r_u2_mk.status_code == 200, r_u2_mk.text
            mk_data = r_u2_mk.json()
            assert mk_data["has_personal_keys"] is True
            assert mk_data["gemini_configured"] is True
            assert mk_data["openrouter_configured"] is True
            assert mk_data["openrouter_model"] == "openrouter/free"
            assert mk_data["the_odds_api_configured"] is True
            assert mk_data["football_data_configured"] is True
            assert mk_data["api_football_configured"] is True
            assert mk_data["effective_scope"] == "personale"
            assert "AIzaAmico1PersonalKey999" not in str(mk_data)  # mai restituita in chiaro
            assert "sk-or-v1-amico1-free" not in str(mk_data)
            assert "odds_amico1_secret_123" not in str(mk_data)

            # /api/matches/sync/status per Amico1 vede le sue chiavi live personali, mentre l'Admin no
            r_u2_sync = client.get("/api/matches/sync/status", headers=headers_u2)
            assert r_u2_sync.status_code == 200
            assert r_u2_sync.json()["odds_api_configured"] is True
            assert r_u2_sync.json()["stats_api_configured"] is True

            r_adm_sync = client.get("/api/matches/sync/status", headers=headers)
            assert r_adm_sync.status_code == 200
            assert r_adm_sync.json()["odds_api_configured"] is False
            assert r_adm_sync.json()["stats_api_configured"] is False

            # /api/ai/status per Amico1 usa ora la sua chiave personale
            r_u2_st1 = client.get("/api/ai/status", headers=headers_u2)
            assert r_u2_st1.status_code == 200
            assert r_u2_st1.json()["scope"] == "personale"
            assert r_u2_st1.json()["provider"] == "gemini (personale)"

            # Isolamento: l'Admin (Enrico) NON vede e NON usa le chiavi personali di Amico1
            r_adm_mk = client.get("/api/ai/my-keys", headers=headers)
            assert r_adm_mk.status_code == 200
            assert r_adm_mk.json()["has_personal_keys"] is False
            assert r_adm_mk.json()["the_odds_api_configured"] is False
            assert r_adm_mk.json()["effective_scope"] == "gruppo"
            assert "AIzaAmico1PersonalKey999" not in str(r_adm_mk.json())
            assert "odds_amico1_secret_123" not in str(r_adm_mk.json())

            r_adm_st = client.get("/api/ai/status", headers=headers)
            assert r_adm_st.json()["scope"] == "gruppo"
            assert r_adm_st.json()["provider"] == "deepseek (gruppo)"

            # Backup personale di Amico1 contiene SOLO le sue chiavi (AI + Dati Live)
            r_u2_bk = client.get("/api/ai/my-keys/backup", headers=headers_u2)
            assert r_u2_bk.status_code == 200, r_u2_bk.text
            assert r_u2_bk.json()["keys"]["gemini_api_key"] == "AIzaAmico1PersonalKey999"
            assert r_u2_bk.json()["keys"]["the_odds_api_key"] == "odds_amico1_secret_123"
            assert r_u2_bk.json()["keys"]["football_data_api_key"] == "fd_amico1_secret_456"
            assert r_u2_bk.json()["keys"]["api_football_key"] == "apif_amico1_secret_789"
            assert r_u2_bk.json()["keys"]["deepseek_api_key"] == ""

            # Rimozione chiavi personali di Amico1 -> torna automaticamente al gruppo
            r_u2_clr = client.patch(
                "/api/ai/my-keys",
                headers=headers_u2,
                json={
                    "gemini_api_key": "",
                    "openrouter_api_key": "",
                    "the_odds_api_key": "",
                    "football_data_api_key": "",
                    "api_football_key": "",
                    "ai_provider_preference": "auto",
                },
            )
            assert r_u2_clr.status_code == 200
            assert r_u2_clr.json()["has_personal_keys"] is False
            assert r_u2_clr.json()["openrouter_configured"] is False
            assert r_u2_clr.json()["the_odds_api_configured"] is False
            assert r_u2_clr.json()["effective_scope"] == "gruppo"

            r_u2_tk = client.post("/api/ai/my-keys/test", headers=headers_u2)
            assert r_u2_tk.status_code == 200, r_u2_tk.text
            assert r_u2_tk.json()["results"]["gemini"]["status"] == "missing"
            assert r_u2_tk.json()["results"]["openrouter"]["status"] == "missing"
            assert r_u2_tk.json()["results"]["the_odds_api"]["status"] == "missing"
            assert r_u2_tk.json()["results"]["football_data"]["status"] == "missing"
            assert r_u2_tk.json()["results"]["api_football"]["status"] == "missing"

            # Rimuovi le chiavi fittizie di gruppo per testare i flussi AI locali senza chiamate esterne
            r_set_clr = client.patch(
                "/api/group/settings",
                headers=headers,
                json={
                    "gemini_api_key": "",
                    "openrouter_api_key": "",
                    "deepseek_api_key": "",
                    "openai_api_key": "",
                    "ai_provider_preference": "auto",
                },
            )
            assert r_set_clr.status_code == 200
            assert r_set_clr.json()["gemini_configured"] is False
            assert r_set_clr.json()["openrouter_configured"] is False
            assert r_set_clr.json()["deepseek_configured"] is False
            assert r_set_clr.json()["active_ai_provider"] is None

            r_tk = client.post("/api/group/settings/test-keys", headers=headers)
            assert r_tk.status_code == 200, r_tk.text
            assert r_tk.json()["results"]["gemini"]["status"] == "missing"
            assert r_tk.json()["results"]["openrouter"]["status"] == "missing"

            # 5. Matches, Poisson, Value Bets, Movements (inclusa Serie A e Serie B)
            r = client.get("/api/matches", headers=headers)
            assert r.status_code == 200, r.text
            matches = r.json()["matches"]
            assert len(matches) >= 12
            r_sa = client.get("/api/matches?league=SA", headers=headers)
            assert r_sa.status_code == 200 and len(r_sa.json()["matches"]) >= 1
            assert all(m["league_code"] == "SA" for m in r_sa.json()["matches"])
            r_sb = client.get("/api/matches?league=SB", headers=headers)
            assert r_sb.status_code == 200 and len(r_sb.json()["matches"]) >= 1
            assert all(m["league_code"] == "SB" for m in r_sb.json()["matches"])
            r_el = client.get("/api/matches?league=EL", headers=headers)
            assert r_el.status_code == 200 and len(r_el.json()["matches"]) >= 1
            assert all(m["league_code"] == "EL" for m in r_el.json()["matches"])
            m0 = matches[-1]
            assert "1X2" in m0["poisson"]["markets"]
            assert "OU25" in m0["poisson"]["markets"]
            assert "BTTS" in m0["poisson"]["markets"]
            vb_total = sum(len(m["value_bets"]) for m in matches)
            print(f"Matches: {len(matches)}, ValueBets: {vb_total}")

            r_mv = client.get("/api/matches/movements/all", headers=headers)
            assert r_mv.status_code == 200 and len(r_mv.json()["movements"]) > 0
            print(f"Movements detected: {len(r_mv.json()['movements'])}")

            # 6. Backtest
            r_bt = client.post(
                "/api/matches/backtest",
                headers=headers,
                json={"min_edge_pct": 3.0, "market": "ALL"},
            )
            assert r_bt.status_code == 200, r_bt.text
            bt = r_bt.json()["summary"]
            print(
                f"Backtest: evaluated={bt['evaluated_matches']}, "
                f"acc1x2={bt['accuracy_1x2_pct']}%, brier={bt['brier_score_1x2']}, "
                f"vb={bt['value_bets_count']}, roi={bt['simulated_roi_pct']}%"
            )

            # 7. Personal Register + CLV + Pre-match Board + Stats
            r_bet = client.post(
                "/api/bets",
                headers=headers,
                json={
                    "match_id": m0["id"],
                    "league_name": m0["league_name"],
                    "match_label": f"{m0['home_team']} - {m0['away_team']}",
                    "market": "1X2",
                    "selection": "1",
                    "odds": 2.15,
                    "stake": 10.0,
                    "bookmaker": "Snai",
                    "is_shared": True,
                    "notes": "Test pre-match",
                },
            )
            assert r_bet.status_code == 200, r_bet.text
            created_bet = r_bet.json()
            assert created_bet["clv_pct"] is not None
            print(f"Created bet id={created_bet['id']}, CLV={created_bet['clv_pct']}%")

            r_lb = client.get("/api/group/leaderboard", headers=headers)
            assert r_lb.status_code == 200 and len(r_lb.json()["leaderboard"]) == 2

            r_board = client.get("/api/group/board", headers=headers)
            assert r_board.status_code == 200 and any(
                x["id"] == created_bet["id"] for x in r_board.json()["items"]
            )

            r_rx = client.post(
                f"/api/group/board/{created_bet['id']}/reactions",
                headers=headers,
                json={"emoji": "🔥"},
            )
            assert r_rx.status_code == 200

            r_del = client.delete(f"/api/bets/{created_bet['id']}", headers=headers)
            assert r_del.status_code == 200

            # 8. AI News (max 5 lines + cache), Chat, Recommendations, Parse Slip
            r_news1 = client.get(f"/api/ai/news/{m0['id']}", headers=headers)
            assert r_news1.status_code == 200, r_news1.text
            lines = [l for l in r_news1.json()["summary"].splitlines() if l.strip()]
            assert len(lines) <= 5, f"Too many lines: {len(lines)}"
            r_news2 = client.get(f"/api/ai/news/{m0['id']}", headers=headers)
            assert r_news2.json()["cached"] is True

            r_chat = client.post(
                "/api/ai/chat",
                headers=headers,
                json={"message": "Cosa mi consigli di giocare oggi?"},
            )
            assert r_chat.status_code == 200 and len(r_chat.json()["reply"]) > 20

            r_rec_s = client.post(
                "/api/ai/recommendations",
                headers=headers,
                json={
                    "risk_profile": "BILANCIATO",
                    "bet_mode": "SINGOLE",
                    "max_picks": 3,
                    "bankroll": 100.0,
                },
            )
            assert r_rec_s.status_code == 200, r_rec_s.text
            rec_s = r_rec_s.json()
            assert len(rec_s["picks"]) >= 1
            assert rec_s["picks"][0]["suggested_stake_amount"] > 0

            r_rec_m = client.post(
                "/api/ai/recommendations",
                headers=headers,
                json={
                    "risk_profile": "PRUDENTE",
                    "bet_mode": "MULTIPLA",
                    "max_picks": 3,
                    "bankroll": 200.0,
                },
            )
            assert r_rec_m.status_code == 200, r_rec_m.text
            rec_m = r_rec_m.json()
            assert rec_m["accumulator"] is not None and rec_m["accumulator"]["combined_odds"] > 1.0

            # Test selezione esplicita di partite/squadre
            picked_ids = [matches[0]["id"], matches[1]["id"]]
            r_rec_sel = client.post(
                "/api/ai/recommendations",
                headers=headers,
                json={
                    "risk_profile": "BILANCIATO",
                    "bet_mode": "SINGOLE",
                    "bankroll": 100.0,
                    "match_ids": picked_ids,
                },
            )
            assert r_rec_sel.status_code == 200, r_rec_sel.text
            got_ids = {p["match_id"] for p in r_rec_sel.json()["picks"]}
            assert got_ids == set(picked_ids), f"Expected {picked_ids}, got {got_ids}"

            # Test modalità dedicata Solo Multigol (pulsante "Multigol Consigliato")
            r_rec_mg = client.post(
                "/api/ai/recommendations",
                headers=headers,
                json={
                    "risk_profile": "BILANCIATO",
                    "bet_mode": "SINGOLE",
                    "bankroll": 100.0,
                    "match_ids": picked_ids,
                    "only_multigol": True,
                },
            )
            assert r_rec_mg.status_code == 200, r_rec_mg.text
            rec_mg = r_rec_mg.json()
            assert len(rec_mg["picks"]) == len(picked_ids)
            assert all(pk["market"] == "MULTIGOL" for pk in rec_mg["picks"]), rec_mg["picks"]
            assert all(pk["selection"].startswith("MG ") for pk in rec_mg["picks"]), rec_mg["picks"]
            assert all(pk.get("is_estimated_odds") is True for pk in rec_mg["picks"])
            assert rec_mg["context_signals"].get("only_multigol") is True
            assert rec_mg["context_signals"].get("multigol_enabled") is True

            r_parse = client.post(
                "/api/ai/parse-slip/text",
                headers=headers,
                json={"text": "Inter - Milan, Over 2.5 a 1.88 su Snai, stake 25"},
            )
            assert r_parse.status_code == 200
            p = r_parse.json()["parsed"]
            assert p["odds"] == 1.88 and p["stake"] == 25.0 and p["bookmaker"] == "Snai"

            # 9. Storico richieste AI salvato con data/ora e utente + permessi eliminazione
            r_u2_chat = client.post(
                "/api/ai/chat",
                headers=headers_u2,
                json={"message": "Mostrami la classifica del gruppo"},
            )
            assert r_u2_chat.status_code == 200, r_u2_chat.text
            u2_chat = r_u2_chat.json()
            assert u2_chat["history_id"] is not None
            assert u2_chat["created_at"]
            assert u2_chat["requested_by"]["username"] == "Amico1"

            r_hist_all = client.get("/api/ai/history?limit=50", headers=headers)
            assert r_hist_all.status_code == 200, r_hist_all.text
            hist_data = r_hist_all.json()
            assert hist_data["total"] >= 7  # news + 2 chat + 3 rec + 1 parse
            kinds_found = {it["kind"] for it in hist_data["items"]}
            assert {"RECOMMENDATIONS", "CHAT", "NEWS_SUMMARY", "PARSE_SLIP"}.issubset(kinds_found)
            users_found = {it["user"]["username"] for it in hist_data["items"]}
            assert {"Enrico", "Amico1"}.issubset(users_found)
            assert all(it["created_at"] for it in hist_data["items"])

            # Filtro per utente (scope=mine) e per kind
            r_hist_u2 = client.get("/api/ai/history?scope=mine", headers=headers_u2)
            assert r_hist_u2.status_code == 200
            assert r_hist_u2.json()["total"] == 1
            assert r_hist_u2.json()["items"][0]["user"]["username"] == "Amico1"

            r_hist_rec = client.get("/api/ai/history?kind=RECOMMENDATIONS", headers=headers)
            assert r_hist_rec.status_code == 200
            assert len(r_hist_rec.json()["items"]) == 4
            assert all(it["kind"] == "RECOMMENDATIONS" for it in r_hist_rec.json()["items"])
            assert any("Multigol Consigliato" in it["title"] for it in r_hist_rec.json()["items"])

            # Amico1 NON può cancellare una voce di Enrico, ma può cancellare la propria
            enrico_item_id = r_hist_rec.json()["items"][0]["id"]
            r_del_forbid = client.delete(f"/api/ai/history/{enrico_item_id}", headers=headers_u2)
            assert r_del_forbid.status_code == 403, r_del_forbid.text

            r_del_own = client.delete(f"/api/ai/history/{u2_chat['history_id']}", headers=headers_u2)
            assert r_del_own.status_code == 200, r_del_own.text

            # 10. Filtro partite già giocate (escluse di default, incluse con include_played=true)
            from datetime import datetime, timedelta, timezone
            from app.database import SessionLocal
            from app.models import Match

            db_chk = SessionLocal()
            try:
                old_match = Match(
                    external_id="test_old_finished_001",
                    league_code="SA",
                    league_name="Serie A",
                    home_team="Squadra Vecchia A",
                    away_team="Squadra Vecchia B",
                    commence_time=datetime.now(timezone.utc) - timedelta(hours=5),
                    status="SCHEDULED",
                    is_demo=False,
                )
                db_chk.add(old_match)
                db_chk.commit()
                old_id = old_match.id
            finally:
                db_chk.close()

            r_default = client.get("/api/matches?league=SA", headers=headers)
            assert r_default.status_code == 200
            d_def = r_default.json()
            assert d_def["played_count"] == 1
            assert all(m["id"] != old_id for m in d_def["matches"])

            r_with_played = client.get("/api/matches?league=SA&include_played=true", headers=headers)
            assert r_with_played.status_code == 200
            d_inc = r_with_played.json()
            found_old = [m for m in d_inc["matches"] if m["id"] == old_id]
            assert len(found_old) == 1
            assert found_old[0]["status"] == "FINISHED"

            # 11. Pool 4 chiavi The Odds API solo sul gruppo condiviso (solo Admin) + failover automatico
            r_u2_odds_forbid = client.patch(
                "/api/group/settings",
                headers=headers_u2,
                json={"the_odds_api_key_2": "odds_hack_key"},
            )
            assert r_u2_odds_forbid.status_code == 403, r_u2_odds_forbid.text

            r_odds_pool = client.patch(
                "/api/group/settings",
                headers=headers,
                json={
                    "the_odds_api_key": "odds_key_slot_1_secret",
                    "the_odds_api_key_2": "odds_key_slot_2_secret",
                    "the_odds_api_key_3": "odds_key_slot_3_secret",
                    "the_odds_api_key_4": "odds_key_slot_4_secret",
                },
            )
            assert r_odds_pool.status_code == 200, r_odds_pool.text
            op = r_odds_pool.json()
            assert op["the_odds_api_configured"] is True
            assert op["the_odds_api_configured_count"] == 4
            assert op["the_odds_api_active_slot"] == 1
            for raw_k in (
                "odds_key_slot_1_secret",
                "odds_key_slot_2_secret",
                "odds_key_slot_3_secret",
                "odds_key_slot_4_secret",
            ):
                assert raw_k not in str(op)

            r_kb_odds = client.get("/api/group/settings/keybackup", headers=headers)
            assert r_kb_odds.status_code == 200
            kb_keys = r_kb_odds.json()["keys"]
            assert kb_keys["the_odds_api_key"] == "odds_key_slot_1_secret"
            assert kb_keys["the_odds_api_key_2"] == "odds_key_slot_2_secret"
            assert kb_keys["the_odds_api_key_3"] == "odds_key_slot_3_secret"
            assert kb_keys["the_odds_api_key_4"] == "odds_key_slot_4_secret"

            # Simula failover automatico:
            # Slot 1 -> HTTP 401 (OUT_OF_USAGE_CREDITS)
            # Slot 2 -> HTTP 200 ma x-requests-remaining=0 (esaurita dopo 1 richiesta -> passa a Slot 3!)
            # Slot 3 -> HTTP 200 con x-requests-remaining=480 -> resta attiva su Slot 3
            import asyncio
            import httpx
            from app.services.data_sync import (
                request_the_odds_api_with_failover,
                resolve_odds_api_candidates,
            )
            from app.services.notifications import set_active_group_odds_slot

            called_keys: list[str] = []

            def _mock_handler(request: httpx.Request) -> httpx.Response:
                k = request.url.params.get("apiKey", "")
                called_keys.append(k)
                if k == "odds_key_slot_1_secret":
                    return httpx.Response(
                        401,
                        json={"error_code": "OUT_OF_USAGE_CREDITS", "message": "Usage quota has been reached."},
                        headers={"x-requests-remaining": "0", "x-requests-used": "500"},
                    )
                if k == "odds_key_slot_2_secret":
                    return httpx.Response(
                        200,
                        json=[],
                        headers={"x-requests-remaining": "0", "x-requests-used": "500"},
                    )
                if k == "odds_key_slot_3_secret":
                    return httpx.Response(
                        200,
                        json=[],
                        headers={"x-requests-remaining": "480", "x-requests-used": "20"},
                    )
                return httpx.Response(200, json=[], headers={"x-requests-remaining": "500", "x-requests-used": "0"})

            async def _run_failover_test():
                cands, is_pers = resolve_odds_api_candidates(None)
                assert is_pers is False
                assert [s for s, _ in cands] == [1, 2, 3, 4]
                exhausted: set[int] = set()
                transport = httpx.MockTransport(_mock_handler)
                async with httpx.AsyncClient(transport=transport) as mock_client:
                    # 1a chiamata: slot 1 fallisce (401) -> failover immediato a slot 2 (200, rem=0) -> raccomanda slot 3
                    r1, slot1, rem1, _, rec1 = await request_the_odds_api_with_failover(
                        mock_client,
                        "https://api.the-odds-api.com/v4/sports/soccer_italy_serie_a/odds/",
                        {"regions": "eu"},
                        cands,
                        exhausted,
                        is_personal=False,
                    )
                    assert r1 is not None and r1.status_code == 200
                    assert slot1 == 2 and rem1 == 0 and rec1 == 3
                    assert exhausted == {1, 2}

                    # 2a chiamata: salta 1 e 2, usa subito slot 3 (200, rem=480) -> raccomanda slot 3
                    r2, slot2, rem2, _, rec2 = await request_the_odds_api_with_failover(
                        mock_client,
                        "https://api.the-odds-api.com/v4/sports/soccer_epl/odds/",
                        {"regions": "eu"},
                        cands,
                        exhausted,
                        is_personal=False,
                    )
                    assert r2 is not None and r2.status_code == 200
                    assert slot2 == 3 and rem2 == 480 and rec2 == 3
                    return rec2

            final_slot = asyncio.run(_run_failover_test())
            assert called_keys == [
                "odds_key_slot_1_secret",
                "odds_key_slot_2_secret",
                "odds_key_slot_3_secret",
            ]

            db_slot = SessionLocal()
            try:
                set_active_group_odds_slot(db_slot, final_slot)
            finally:
                db_slot.close()

            r_sync_st = client.get("/api/matches/sync/status", headers=headers)
            assert r_sync_st.status_code == 200
            sst = r_sync_st.json()
            assert sst["odds_api_configured"] is True
            assert sst["odds_api_keys_count"] == 4
            assert sst["odds_api_active_slot"] == 3
            assert sst["odds_api_scope"] == "gruppo"

            # Rimozione slot 1: il pool rimane attivo con 3 chiavi su slot 3
            r_rm1 = client.patch("/api/group/settings", headers=headers, json={"the_odds_api_key": ""})
            assert r_rm1.status_code == 200
            assert r_rm1.json()["the_odds_api_configured"] is True
            assert r_rm1.json()["the_odds_api_configured_count"] == 3
            assert r_rm1.json()["the_odds_api_active_slot"] == 3

            # 12. Ottimizzazioni consumo crediti The Odds API (quiet hours, TTL adattivo, sync per singolo campionato + commenceTimeTo)
            from app.config import settings as app_settings
            from app.services.data_sync import (
                get_league_effective_ttl_minutes,
                is_in_odds_quiet_hours,
                sync_odds_from_the_odds_api,
            )

            db_opt = SessionLocal()
            orig_sync_interval = app_settings.SYNC_INTERVAL_MINUTES
            app_settings.SYNC_INTERVAL_MINUTES = 240
            try:
                night_dt = datetime(2026, 4, 15, 2, 0, tzinfo=timezone.utc)  # 04:00 Europe/Rome
                day_dt = datetime(2026, 4, 15, 13, 0, tzinfo=timezone.utc)  # 15:00 Europe/Rome
                assert is_in_odds_quiet_hours(db_opt, now=night_dt) is True
                assert is_in_odds_quiet_hours(db_opt, now=day_dt) is False

                # Di base (nessuna partita reale imminente) TTL = 240 min
                assert get_league_effective_ttl_minutes(db_opt, "SA", now=day_dt) == 240

                # Con partita reale in partenza entro 2 ore, TTL adattivo scende a 60 min (e quiet hours si disattiva)
                imminent_match = Match(
                    external_id="oddsapi_test_imminent_1",
                    league_code="SA",
                    league_name="Serie A",
                    home_team="Inter",
                    away_team="Napoli",
                    commence_time=day_dt + timedelta(minutes=90),
                    status="SCHEDULED",
                    is_demo=False,
                )
                db_opt.add(imminent_match)
                db_opt.commit()
                assert get_league_effective_ttl_minutes(db_opt, "SA", now=day_dt) == 60
                assert get_league_effective_ttl_minutes(db_opt, "PL", now=day_dt) == 240
                db_opt.delete(imminent_match)
                db_opt.commit()

                # Verifica sync per singola lega ("SA"): chiama solo soccer_italy_serie_a con commenceTimeTo,
                # e una seconda chiamata non forzata usa la cache con 0 chiamate HTTP.
                captured_urls: list[str] = []

                class _FakeAsyncClient:
                    def __init__(self, *args, **kwargs):
                        pass

                    async def __aenter__(self):
                        return self

                    async def __aexit__(self, *args):
                        return False

                    async def get(self, url, params=None):
                        captured_urls.append(f"{url}|{params.get('commenceTimeTo', '') if params else ''}")
                        return httpx.Response(
                            200,
                            json=[],
                            headers={"x-requests-remaining": "490", "x-requests-used": "10"},
                        )

                orig_async_client = httpx.AsyncClient
                httpx.AsyncClient = _FakeAsyncClient
                try:
                    r_sync1 = asyncio.run(
                        sync_odds_from_the_odds_api(db_opt, force=False, league_codes=["SA"])
                    )
                    assert r_sync1["status"] == "synced"
                    assert len(captured_urls) == 1
                    assert "soccer_italy_serie_a" in captured_urls[0]
                    assert captured_urls[0].endswith("Z")

                    r_sync2 = asyncio.run(
                        sync_odds_from_the_odds_api(db_opt, force=False, league_codes=["SA"])
                    )
                    assert r_sync2["status"] == "cached"
                    assert len(captured_urls) == 1  # 0 nuove chiamate HTTP!
                finally:
                    httpx.AsyncClient = orig_async_client
            finally:
                app_settings.SYNC_INTERVAL_MINUTES = orig_sync_interval
                db_opt.close()

            # 13. Verifica scelta attiva AI in Consigli AI + dossier arricchito + ragionamento strutturato + NO BET (PASSA)
            from app.services import ai_assistant as ai_mod
            import json as _json

            assert "derived_markets" in m0["poisson"]
            assert "DC" in m0["poisson"]["derived_markets"]
            assert "1X" in m0["poisson"]["derived_markets"]["DC"]
            assert "OU15" in m0["poisson"]["derived_markets"]

            r_set_mock = client.patch(
                "/api/group/settings",
                headers=headers,
                json={"gemini_api_key": "AIzaMockActiveSelectionKey123", "gemini_model": "gemini-2.5-flash"},
            )
            assert r_set_mock.status_code == 200

            captured_prompts: list[str] = []
            m_pick = matches[0]
            m_pass = matches[1]

            # Verifica resilienza parser JSON con caratteri di controllo non escapati (tipico output Gemini)
            raw_dirty_json = '{\n  "overall_view": "Prima riga\nseconda riga\tcon tab",\n  "picks": [],\n}'
            parsed_dirty = ai_mod._extract_json_object(raw_dirty_json)
            assert "Prima riga" in parsed_dirty["overall_view"] and "seconda riga" in parsed_dirty["overall_view"]

            async def _fake_call_llm(system_prompt, user_prompt, image_bytes=None, image_mime="image/jpeg", user=None, provider_override=None, expect_json=False):
                captured_prompts.append(user_prompt)
                return (
                    _json.dumps({
                        "strategy_summary": "Strategia prudente con scelta attiva: confermato un esito solido e scartata la seconda partita per rischio trappola.",
                        "risk_warning": "Gestisci sempre il bankroll con stake contenuti.",
                        "picks": [
                            {
                                "match_id": m_pick["id"],
                                "market": "1X2",
                                "selection": "1",
                                "ai_prob_pct": 61.5,
                                "delta_vs_poisson": "+3% per motivazioni classifica e buon rendimento casalingo",
                                "trap_risk": "Basso",
                                "key_factors_pro": ["Fattore campo solido", "Classifica favorevole"],
                                "key_factors_contra": ["Leggero turnover possibile"],
                                "confidence": "Alto",
                                "stake_units": 2.0,
                                "rationale": "Scelta attiva confermata dai dati di casa, classifica e copertura 1X elevata.",
                            }
                        ],
                        "passed_matches": [
                            {
                                "match_id": m_pass["id"],
                                "trap_risk": "Alto",
                                "reason": "Partita troppo equilibrata con quota trappola per profilo Prudente.",
                            }
                        ],
                    }, ensure_ascii=False),
                    "gemini / gemini-2.5-flash (gruppo)",
                )

            async def _fake_enrich(db_s, an, nm, user=None):
                return nm, {}, {"rss_matches": 1, "injuries_api_used": False}

            orig_call_llm = ai_mod._call_llm_with_fallback
            orig_enrich = ai_mod._enrich_news_and_injuries_for_matches
            ai_mod._call_llm_with_fallback = _fake_call_llm
            ai_mod._enrich_news_and_injuries_for_matches = _fake_enrich
            try:
                r_active = client.post(
                    "/api/ai/recommendations",
                    headers=headers,
                    json={
                        "risk_profile": "PRUDENTE",
                        "bet_mode": "SINGOLE",
                        "bankroll": 100.0,
                        "match_ids": [m_pick["id"], m_pass["id"]],
                        "include_btts": False,
                    },
                )
                assert r_active.status_code == 200, r_active.text
                act = r_active.json()
                assert act["selection_mode"] == "ai_active", act
                assert len(act["picks"]) == 1 and act["picks"][0]["match_id"] == m_pick["id"]
                assert act["picks"][0]["ai_prob_pct"] == 61.5
                assert act["picks"][0]["ai_edge_pct"] is not None
                assert act["picks"][0]["trap_risk"] == "Basso"
                assert len(act["picks"][0]["key_factors_pro"]) == 2
                assert len(act["passed_matches"]) == 1 and act["passed_matches"][0]["match_id"] == m_pass["id"]
                assert act["context_signals"]["standings_used"] is True
                assert act["context_signals"]["time_decay_active"] is True
                assert act["context_signals"]["sharp_matches"] >= 1
                assert len(act["context_signals"]["extra_markets_quoted"]) >= 1
                assert captured_prompts and "top_risultati_esatti" in captured_prompts[0]
                assert "mercati_copertura_poisson" in captured_prompts[0]
                assert "classifica" in captured_prompts[0]
                assert "prob_sharp_fair_pct" in captured_prompts[0]
                assert "prob_ibrida_pct" in captured_prompts[0]
                assert "ANCORAGGIO ANTI-OVERCONFIDENCE" in captured_prompts[0]
                # Verifica ordine CoT nel template JSON: fattori pro/contro PRIMA della scelta selection
                tpl_slice = captured_prompts[0].split("mantenendo esattamente quest'ordine", 1)[1]
                assert tpl_slice.index('"key_factors_pro"') < tpl_slice.index('"selection"')

                # 14. Verifica word-boundary RSS (no falsi match su 'intervista'/'realtà'), normalizzazione mercati extra (DC/OU15/DNB) e pre-ranking
                inter_pats = ai_mod._build_team_rss_patterns("Inter")
                assert ai_mod._team_matches_rss("infortunio inter: lautaro in dubbio", inter_pats) is True
                assert ai_mod._team_matches_rss("intervista esclusiva sul calcio interno", inter_pats) is False
                rm_pats = ai_mod._build_team_rss_patterns("Real Madrid")
                assert ai_mod._team_matches_rss("real madrid: vinicius recuperato", rm_pats) is True
                assert ai_mod._team_matches_rss("la realtà del campionato spagnolo", rm_pats) is False

                assert ai_mod._normalize_market_selection("DC", "1X") == ("DC", "1X")
                assert ai_mod._normalize_market_selection("OU15", "Over 1.5") == ("OU15", "Over 1.5")
                assert ai_mod._normalize_market_selection("DNB", "1 DNB") == ("DNB", "1 DNB")

                # Verifica pre-ranking automatico (riduce >8 match a 8 quando match_ids è omesso)
                captured_prompts.clear()
                r_auto = client.post(
                    "/api/ai/recommendations",
                    headers=headers,
                    json={
                        "risk_profile": "BILANCIATO",
                        "bet_mode": "SINGOLE",
                        "max_picks": 3,
                        "bankroll": 100.0,
                        "include_btts": False,
                    },
                )
                assert r_auto.status_code == 200, r_auto.text
                auto_sig = r_auto.json().get("context_signals") or {}
                assert auto_sig.get("matches_in_dossier", 0) <= 8

                # 15. Verifica Tracking Performance AI (GET /api/ai/performance + settlement post-partita con ROI, Brier e CLV)
                r_perf0 = client.get("/api/ai/performance", headers=headers)
                assert r_perf0.status_code == 200, r_perf0.text
                perf0 = r_perf0.json()
                assert perf0["overall"]["total_picks"] >= 1

                # Simula conclusione del match pronosticato (2-0 -> '1' WON) e verifica auto-settlement AI performance
                db_perf = SessionLocal()
                try:
                    m_done = db_perf.query(Match).filter(Match.id == m_pick["id"]).first()
                    assert m_done is not None
                    m_done.status = "FINISHED"
                    m_done.home_score = 2
                    m_done.away_score = 0
                    db_perf.commit()
                finally:
                    db_perf.close()

                r_perf1 = client.get("/api/ai/performance", headers=headers)
                assert r_perf1.status_code == 200, r_perf1.text
                perf1 = r_perf1.json()
                assert perf1["overall"]["settled_picks"] >= 1
                assert perf1["overall"]["won"] >= 1
                gem_row = next((x for x in perf1["by_provider"] if x["provider"] == "gemini"), None)
                assert gem_row is not None and gem_row["won"] >= 1 and gem_row["brier_ai"] is not None

                # 16. Verifica contesto Chat AI allineato al dossier arricchito
                captured_prompts.clear()
                r_chat_ai = client.post(
                    "/api/ai/chat",
                    headers=headers,
                    json={"message": f"Analizza {m_pass['home_team']} vs {m_pass['away_team']}"},
                )
                assert r_chat_ai.status_code == 200, r_chat_ai.text
                assert captured_prompts and "dossier_partite_principali" in captured_prompts[0]
                assert "prob_sharp_fair_pct" in captured_prompts[0]

                # 17. Verifica Multigol completo (18 fasce Poisson, auto-settlement, parser schedina, AI include_multigol)
                from app.services.bet_settlement import evaluate_bet_outcome
                from app.services.poisson import derive_multigol_market_from_totals

                mg_block = m0["poisson"]["multigol"]
                assert len(mg_block["total"]) == 10
                assert len(mg_block["home"]) == 4
                assert len(mg_block["away"]) == 4
                assert "MG 2-4" in mg_block["total"] and "MG Casa 1-3" in mg_block["home"] and "MG Ospite 1-2" in mg_block["away"]

                # Derivazione esatta da alternate_totals
                mg_der = derive_multigol_market_from_totals({0.5: 0.92, 1.5: 0.74, 2.5: 0.52, 3.5: 0.28, 4.5: 0.14, 5.5: 0.05})
                assert "MG 2-4" in mg_der and abs(mg_der["MG 2-4"]["market_fair_prob"] - 0.60) < 0.01

                # Auto-settlement Multigol (partita, casa, ospite, combo)
                assert evaluate_bet_outcome("MULTIGOL", "MG 1-3", 2, 1) == "WON"
                assert evaluate_bet_outcome("MULTIGOL", "MG 1-3", 3, 1) == "LOST"
                assert evaluate_bet_outcome("MULTIGOL", "MG Casa 1-3", 2, 4) == "WON"
                assert evaluate_bet_outcome("MULTIGOL", "MG Ospite 1-2", 2, 0) == "LOST"
                assert evaluate_bet_outcome("Combo", "1X + MG 1-4", 2, 1) == "WON"
                assert evaluate_bet_outcome("Combo", "1X + MG 1-4", 0, 2) == "LOST"

                # Parser testo schedina Multigol + normalizzatore AI
                p_mg = ai_mod._regex_parse_slip_text("Inter - Milan, Multigol 2-4 a 1.62 su Snai, 20€")
                assert p_mg["market"] == "MULTIGOL" and p_mg["selection"] == "MG 2-4" and p_mg["odds"] == 1.62
                assert ai_mod._normalize_market_selection("MULTIGOL", "Multigol 2-4") == ("MULTIGOL", "MG 2-4")
                assert ai_mod._normalize_market_selection("MULTIGOL", "MG Casa 1-3") == ("MULTIGOL", "MG Casa 1-3")
                assert ai_mod._normalize_market_selection("MULTIGOL", "Multigol Ospite 1-2") == ("MULTIGOL", "MG Ospite 1-2")

                # Consigli AI con include_multigol=True -> accetta pick MULTIGOL con is_estimated_odds=True
                async def _fake_call_llm_mg(system_prompt, user_prompt, image_bytes=None, image_mime="image/jpeg", user=None, provider_override=None, expect_json=False):
                    captured_prompts.append(user_prompt)
                    return (
                        _json.dumps({
                            "strategy_summary": "Selezionato Multigol 2-4 per alta coerenza con la distribuzione gol attesi.",
                            "risk_warning": "Verifica sempre la quota reale sul bookmaker ADM.",
                            "picks": [
                                {
                                    "match_id": m_pass["id"],
                                    "key_factors_pro": ["Distribuzione gol centrata su 2-4 reti"],
                                    "key_factors_contra": ["Possibile partita bloccata"],
                                    "delta_vs_poisson": "Allineato a Poisson",
                                    "trap_risk": "Basso",
                                    "ai_prob_pct": 66.0,
                                    "market": "MULTIGOL",
                                    "selection": "MG 2-4",
                                    "confidence": "Alto",
                                    "stake_units": 1.5,
                                    "rationale": "Fascia MG 2-4 copre i risultati esatti più probabili.",
                                }
                            ],
                            "passed_matches": [],
                        }, ensure_ascii=False),
                        "gemini / gemini-2.5-flash (gruppo)",
                    )

                captured_prompts.clear()
                ai_mod._call_llm_with_fallback = _fake_call_llm_mg
                r_mg_rec = client.post(
                    "/api/ai/recommendations",
                    headers=headers,
                    json={
                        "risk_profile": "PRUDENTE",
                        "bet_mode": "SINGOLE",
                        "bankroll": 100.0,
                        "match_ids": [m_pass["id"]],
                        "include_btts": False,
                        "include_multigol": True,
                    },
                )
                assert r_mg_rec.status_code == 200, r_mg_rec.text
                mg_res = r_mg_rec.json()
                assert mg_res["selection_mode"] == "ai_active"
                assert mg_res["context_signals"]["multigol_enabled"] is True
                assert len(mg_res["picks"]) == 1
                assert mg_res["picks"][0]["market"] == "MULTIGOL"
                assert mg_res["picks"][0]["selection"] == "MG 2-4"
                assert mg_res["picks"][0]["is_estimated_odds"] is True
                assert captured_prompts and "MERCATO MULTIGOL ABILITATO" in captured_prompts[0]
            finally:
                ai_mod._call_llm_with_fallback = orig_call_llm
                ai_mod._enrich_news_and_injuries_for_matches = orig_enrich

            # 16. Recupero Password (Domanda segreta + Codice Admin monouso), Cambio Password ed Eliminazione Utenti
            # 16a. Registra un terzo utente con domanda di recupero opzionale
            r_inv_rec = client.post("/api/auth/invites", headers=headers, json={"max_uses": 5, "expires_days": 7})
            assert r_inv_rec.status_code == 200, r_inv_rec.text
            rec_inv_code = r_inv_rec.json()["code"]

            r_u3 = client.post(
                "/api/auth/register",
                json={
                    "username": "Amico3",
                    "password": "oldpassword3",
                    "invite_code": rec_inv_code,
                    "favorite_bookmaker": "Sisal",
                    "security_question": "Qual è la tua squadra del cuore?",
                    "security_answer": "  Inter Milano  ",
                },
            )
            assert r_u3.status_code == 200, r_u3.text
            u3_data = r_u3.json()
            u3_id = u3_data["user"]["id"]
            assert u3_data["user"]["has_security_question"] is True
            headers_u3 = {"Authorization": f"Bearer {u3_data['access_token']}"}

            # Crea anche una giocata condivisa per Amico3 così verifichiamo la cancellazione pulita a cascata
            r_u3_bet = client.post(
                "/api/bets",
                headers=headers_u3,
                json={
                    "league_name": "Serie A",
                    "match_label": "Inter - Juve",
                    "market": "1X2",
                    "selection": "1",
                    "odds": 2.0,
                    "stake": 10.0,
                    "bookmaker": "Sisal",
                    "is_shared": True,
                },
            )
            assert r_u3_bet.status_code == 200, r_u3_bet.text

            # Lookup domanda di recupero
            r_rq = client.get("/api/auth/recovery-question?username=amico3")
            assert r_rq.status_code == 200, r_rq.text
            assert r_rq.json()["found"] is True
            assert r_rq.json()["has_security_question"] is True
            assert r_rq.json()["question"] == "Qual è la tua squadra del cuore?"

            # Risposta errata -> 400
            r_rst_bad = client.post(
                "/api/auth/password-reset",
                json={"username": "Amico3", "new_password": "newpassword3", "security_answer": "juventus"},
            )
            assert r_rst_bad.status_code == 400, r_rst_bad.text

            # Risposta corretta (case-insensitive e spazi normalizzati) -> 200 + token valido
            r_rst_ok = client.post(
                "/api/auth/password-reset",
                json={"username": "Amico3", "new_password": "newpassword3", "security_answer": "INTER   milano"},
            )
            assert r_rst_ok.status_code == 200, r_rst_ok.text
            assert r_rst_ok.json()["user"]["username"] == "Amico3"

            # Vecchia password rifiutata, nuova password accettata
            assert client.post("/api/auth/login", json={"username": "Amico3", "password": "oldpassword3"}).status_code == 401
            assert client.post("/api/auth/login", json={"username": "Amico3", "password": "newpassword3"}).status_code == 200

            # 16b. Cambio password da loggato + impostazione domanda di recupero per utente già registrato (Amico1)
            r_sq_u2 = client.put(
                "/api/auth/security-question",
                headers=headers_u2,
                json={
                    "current_password": "password123",
                    "security_question": "In quale città sei nato?",
                    "security_answer": "Roma",
                },
            )
            assert r_sq_u2.status_code == 200, r_sq_u2.text
            assert r_sq_u2.json()["has_security_question"] is True

            r_chg_u2 = client.post(
                "/api/auth/change-password",
                headers=headers_u2,
                json={"current_password": "password123", "new_password": "password456"},
            )
            assert r_chg_u2.status_code == 200, r_chg_u2.text

            # 16c. Codice di reset monouso generato dall'Admin
            # Non-admin -> 403
            r_rc_forbid = client.post(f"/api/auth/members/{u3_id}/reset-code", headers=headers_u2)
            assert r_rc_forbid.status_code == 403, r_rc_forbid.text

            # Admin -> genera codice RST-...
            r_rc_ok = client.post(f"/api/auth/members/{u3_id}/reset-code", headers=headers)
            assert r_rc_ok.status_code == 200, r_rc_ok.text
            reset_code = r_rc_ok.json()["code"]
            assert reset_code.startswith("RST-")

            # Usa il codice di reset -> successo
            r_rst_code = client.post(
                "/api/auth/password-reset",
                json={"username": "Amico3", "new_password": "resetviacode99", "reset_code": reset_code.lower()},
            )
            assert r_rst_code.status_code == 200, r_rst_code.text
            headers_u3_new = {"Authorization": f"Bearer {r_rst_code.json()['access_token']}"}

            # Riutilizzo dello stesso codice monouso -> 400
            r_rst_reuse = client.post(
                "/api/auth/password-reset",
                json={"username": "Amico3", "new_password": "anotherpwd99", "reset_code": reset_code},
            )
            assert r_rst_reuse.status_code == 400, r_rst_reuse.text

            # 16d. Eliminazione utenti da parte dell'Admin
            admin_id = data["user"]["id"]
            # Non-admin non può eliminare
            assert client.delete(f"/api/auth/members/{u3_id}", headers=headers_u2).status_code == 403
            # Admin non può eliminare sé stesso
            assert client.delete(f"/api/auth/members/{admin_id}", headers=headers).status_code == 400
            # Admin elimina Amico3 -> 200
            r_del_u3 = client.delete(f"/api/auth/members/{u3_id}", headers=headers)
            assert r_del_u3.status_code == 200, r_del_u3.text
            assert r_del_u3.json()["deleted_username"] == "Amico3"

            # Il token di Amico3 ora è rifiutato (401) e Amico3 non compare più tra i membri
            assert client.get("/api/auth/me", headers=headers_u3_new).status_code == 401
            members_after = client.get("/api/auth/members", headers=headers).json()
            assert all(m["id"] != u3_id for m in members_after)

            # Pulizia finale chiavi fittizie
            client.patch(
                "/api/group/settings",
                headers=headers,
                json={
                    "gemini_api_key": "",
                    "the_odds_api_key": "",
                    "the_odds_api_key_2": "",
                    "the_odds_api_key_3": "",
                    "the_odds_api_key_4": "",
                },
            )
            print("ALL BACKEND TESTS PASSED!")
    finally:
        from app.database import engine
        engine.dispose()
        if TEST_DB.exists():
            TEST_DB.unlink()


if __name__ == "__main__":
    run_tests()
