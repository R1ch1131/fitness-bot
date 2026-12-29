import os
import hmac
import json
import time
import threading
from datetime import datetime, date, timedelta, timezone
from typing import Dict, Any, List, Optional
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from pydantic import BaseModel

from coach import AIHevyCoach
from storage import Storage
from analyzer import WorkoutAnalyzer
from dashboard_cache import cached_dashboard, clear_dashboard_cache
from config import BASE_DIR, DATA_DIR, WORKOUTS_CACHE_FILE, ROUTINES_CACHE_FILE

from habits_manager import HabitsManager
from books_manager import BooksManager
from media_library import router as media_router, library as media_store, RestoreMediaInput, MediaBackupItem
from catalog import router as catalog_router, CatalogInfo

# Initialize Coach singleton
from trainer_runtime import coach
habits_mgr = HabitsManager()
books_mgr = BooksManager()

app = FastAPI(title="Hevy & YAZIO AI Coach PWA", version="1.0.0")
app.include_router(media_router)
app.include_router(catalog_router)
from energy_drinks import router as energy_router
app.include_router(energy_router)
from study_tracker import router as study_router
app.include_router(study_router)

@app.on_event('startup')
def start_app_services():
    from app_runtime import start_background_services
    start_background_services()

# Enable CORS for local dev (Vite running on localhost:5173)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _get_api_lock_tokens() -> List[str]:
    """Tokens that unlock the private FitPulse API when configured on the server."""
    tokens: List[str] = []
    for env_name in ("API_ACCESS_TOKEN", "HEALTH_IMPORT_TOKEN"):
        val = (os.getenv(env_name) or "").strip()
        if len(val) >= 16 and val not in tokens:
            tokens.append(val)
    return tokens


_PUBLIC_PATHS = {
    "/",
    "/health",
    "/api/health",
    "/api/telegram/webhook",
    "/api/scheduler/tick",
}

_LOCKED_LANDING_HTML = """<!doctype html>
<html lang="ru">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>FitPulse · Private API</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#101714;color:#e6eee8;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif}
.card{background:#19221f;border:1px solid #33473b;border-radius:20px;padding:28px 32px;max-width:360px;text-align:center}
h1{margin:0 0 8px;font-size:20px;color:#79c5a6}p{margin:0;font-size:13px;color:#a4b8aa;line-height:1.5}</style></head>
<body><div class="card"><h1>⚡ FitPulse</h1><p>Личный сервер закрыт ключом доступа.<br>Все личные данные защищены.</p></div></body></html>"""


@app.middleware("http")
async def enforce_private_api_lock(request: Request, call_next):
    if request.method == "OPTIONS":
        return await call_next(request)

    tokens = _get_api_lock_tokens()
    if not tokens:
        return await call_next(request)

    path = request.url.path
    # Keep root `/` returning a static locked placeholder (HTTP 200 for Hugging Face Spaces healthcheck, zero data).
    if path == "/":
        return HTMLResponse(_LOCKED_LANDING_HTML, status_code=200)

    if path in _PUBLIC_PATHS:
        return await call_next(request)

    auth_header = (request.headers.get("authorization") or "").strip()
    if auth_header.lower().startswith("bearer "):
        provided = auth_header[7:].strip()
        if any(hmac.compare_digest(provided, expected) for expected in tokens):
            return await call_next(request)

    return JSONResponse(
        status_code=401,
        content={"detail": "Доступ закрыт. Введи ключ доступа (HEALTH_IMPORT_TOKEN) в настройках приложения."},
    )

TZ_GMT6 = timezone(timedelta(hours=6))

class ChatRequest(BaseModel):
    message: str
    history: Optional[List[Dict[str, str]]] = []

class ToggleHabitRequest(BaseModel):
    habit_id: str
    date: str

class CreateHabitRequest(BaseModel):
    title: str
    category: str
    target_days: Optional[int] = 7

class EditHabitRequest(BaseModel):
    title: Optional[str] = None
    category: Optional[str] = None
    target_days: Optional[int] = None

class CreateBookRequest(BaseModel):
    catalog: Optional[CatalogInfo] = None
    cover_image: Optional[str] = None
    title: str
    author: str
    category: Optional[str] = "Саморазвитие"
    total_pages: Optional[int] = 300
    status: Optional[str] = "reading"
    current_page: Optional[int] = 0
    rating: Optional[float] = None
    notes: Optional[str] = None

class UpdateBookRequest(BaseModel):
    catalog: Optional[CatalogInfo] = None
    cover_image: Optional[str] = None
    title: Optional[str] = None
    author: Optional[str] = None
    category: Optional[str] = None
    status: Optional[str] = None
    current_page: Optional[int] = None
    total_pages: Optional[int] = None
    rating: Optional[float] = None
    notes: Optional[str] = None

class ReadingSessionRequest(BaseModel):
    pages_read: int

@app.get("/api/health")
@app.get("/health")
def health():
    return {"status": "ok", "app": "Hevy & YAZIO AI Coach PWA"}

@app.get("/status")
def status_endpoint():
    try:
        from trainer_runtime import load_workout_tracker, load_pending_checkin
        latest_w = coach.analyzer.get_latest_workout() if coach.analyzer else None
        return {
            "status": "online",
            "workouts_count": len(coach.workouts),
            "latest_workout": latest_w.get("title") if latest_w else None,
            "latest_workout_end": latest_w.get("end_time") if latest_w else None,
            "tracker": load_workout_tracker(),
            "pending_checkin": load_pending_checkin()
        }
    except Exception as e:
        return {"status": "online", "note": str(e)}

@app.get("/logs")
def logs_endpoint():
    try:
        from trainer_runtime import RECENT_LOGS
        return "\n".join(list(RECENT_LOGS)) if RECENT_LOGS else "No logs recorded yet."
    except Exception as e:
        return f"Logs unavailable: {e}"

@app.get("/api/dashboard")
@cached_dashboard
def get_dashboard(request: Request):
    """Returns today's nutrition, next workout, weight status and recent weight trend."""
    now_gmt6 = datetime.now(TZ_GMT6)
    today_date = now_gmt6.date()
    weekdays_ru = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"]
    today_weekday = weekdays_ru[now_gmt6.weekday()]

    # 1. Nutrition for today from YAZIO
    nutrition_data = {
        "calories": 0.0,
        "calories_goal": 2000.0,
        "protein": 0.0,
        "protein_goal": 160.0,
        "carbs": 0.0,
        "fat": 0.0,
        "water_ml": 0,
        "meals": {}
    }

    daily_summary = None
    consumed = None
    try:
        daily_summary = coach.yazio.get_daily_summary(today_date)
        nutrition_data["calories"] = float(daily_summary.get("calories", 0.0))
        nutrition_data["protein"] = float(daily_summary.get("protein", 0.0))
        nutrition_data["fat"] = float(daily_summary.get("fat", 0.0))
        nutrition_data["carbs"] = float(daily_summary.get("carbs", 0.0))
        nutrition_data["water_ml"] = int(daily_summary.get("water_ml", 0))
    except Exception as e:
        print(f"Dashboard summary fetch error: {e}")

    try:
        consumed = coach.yazio.get_consumed_products(today_date)
        nutrition_data["meals"] = consumed.get("meals", {})
    except Exception as e:
        print(f"Dashboard consumed products fetch error: {e}")

    # Today's responses are reused; the existing background sync backfills the week.
    try:
        habits_mgr.sync_with_hevy_and_yazio(coach, daily_summary=daily_summary,
            consumed=consumed, weekly=False, fetch_today=False)
    except Exception as e:
        print(f"Habit auto-sync in dashboard note: {type(e).__name__}")

    # 2. Workout status from Hevy
    workout_data = {
        "today_completed": False,
        "today_workout": None,
        "next_routine": None
    }

    try:
        # Check if today has a completed workout in Hevy
        today_str = today_date.strftime("%Y-%m-%d")
        for w in coach.workouts:
            w_start = w.get("start_time", "")
            if w_start.startswith(today_str):
                workout_data["today_completed"] = True
                an = WorkoutAnalyzer([w])
                workout_data["today_workout"] = an.analyze_workout(w)
                break

        # Get next scheduled routine (cycles through the athlete's actual Hevy routines — 3-day or any split)
        last_w = coach.analyzer.get_latest_workout()
        last_title = last_w.get("title", "").strip().lower() if last_w else ""
        last_routine_id = last_w.get("routine_id") if last_w else None

        target_r = None
        if coach.routines:
            matched_idx = None
            for idx, r in enumerate(coach.routines):
                if last_routine_id and r.get("id") == last_routine_id:
                    matched_idx = idx
                    break
                r_title = r.get("title", "").strip().lower()
                if last_title and r_title and (r_title == last_title or r_title in last_title or last_title in r_title):
                    matched_idx = idx
                    break
            target_r = coach.routines[(matched_idx + 1) % len(coach.routines)] if matched_idx is not None else coach.routines[0]

        if target_r:
            ex_list = []
            for ex in target_r.get("exercises", []):
                t = coach.translate_exercise_title(ex.get("title", ""), template_id=ex.get("exercise_template_id"))
                ex_list.append({
                    "title": t,
                    "target_sets": len(ex.get("sets", [])),
                    "target_reps": "8-12",
                    "last_weight": "По плану"
                })
            workout_data["next_routine"] = {
                "routine_title": target_r.get("title", ""),
                "exercises": ex_list
            }
    except Exception as e:
        print(f"Dashboard workout fetch error: {e}")

    # 3. Weight and profile (YAZIO only)
    profile_data = {
        "current_weight": 96.0,
        "start_weight": 103.0,
        "goal_weight": 80.0,
        "weight_history": [],
        "weight_source": "yazio",
    }

    prof = {}
    yazio_weight_loaded = False
    try:
        prof = coach.yazio.get_user_profile()
        if prof:
            if prof.get("current_weight_kg") is not None or prof.get("current_weight") is not None:
                profile_data["current_weight"] = prof.get("current_weight_kg") if prof.get("current_weight_kg") is not None else prof.get("current_weight")
                yazio_weight_loaded = True
            profile_data["start_weight"] = prof.get("start_weight_kg", prof.get("start_weight", 103.0))
            profile_data["goal_weight"] = prof.get("goal_weight", 80.0)
    except Exception as e:
        print(f"Profile fetch error: {e}")

    # Weight history (past 14 days)
    try:
        from yazio_exporter.export_body import fetch_weight_range
        start_d = (today_date - timedelta(days=14)).strftime("%Y-%m-%d")
        end_d = today_date.strftime("%Y-%m-%d")
        w_map = prof.get('weight_history')
        if w_map is None and coach.yazio.is_configured() and coach.yazio.client:
            w_map = coach.yazio._execute_with_retry(fetch_weight_range, coach.yazio.client, start_d, end_d)
        if w_map:
            sorted_weights = sorted(
                [{"date": k, "weight": round(v, 2)} for k, v in w_map.items() if start_d <= k <= end_d],
                key=lambda x: x["date"]
            )
            profile_data["weight_history"] = sorted_weights
            if sorted_weights and not yazio_weight_loaded:
                profile_data["current_weight"] = sorted_weights[-1]["weight"]
    except Exception as e:
        print(f"Weight history fetch error: {e}")

    weekdays_short = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"]
    today_weekday_short = weekdays_short[now_gmt6.weekday()]
    monday = today_date - timedelta(days=now_gmt6.weekday())
    week_dates = {
        weekdays_short[i]: (monday + timedelta(days=i)).strftime("%Y-%m-%d")
        for i in range(7)
    }

    return {
        "date": today_date.strftime("%Y-%m-%d"),
        "date_formatted": today_date.strftime("%d.%m.%Y"),
        "weekday": today_weekday,
        "weekday_short": today_weekday_short,
        "time": now_gmt6.strftime("%H:%M"),
        "week_dates": week_dates,
        "nutrition": nutrition_data,
        "workout": workout_data,
        "profile": profile_data
    }

@app.get("/api/workouts")
def get_workouts():
    """Returns cached workout history and available routines."""
    analyzed_workouts = []
    for w in coach.workouts[:15]:
        analyzed = coach.analyzer.analyze_workout(w)
        analyzed_workouts.append(analyzed)

    routines = []
    for r in coach.routines:
        exercises = []
        for ex in r.get("exercises", []):
            raw_title = ex.get("title", "")
            tid = ex.get("exercise_template_id")
            ru_title = coach.translate_exercise_title(raw_title, template_id=tid)
            exercises.append({
                "title": ru_title,
                "sets_count": len(ex.get("sets", []))
            })
        routines.append({
            "id": r.get("id"),
            "title": r.get("title"),
            "exercises": exercises
        })

    return {
        "workouts": analyzed_workouts,
        "routines": routines
    }

@app.get("/api/weekly")
def get_weekly(request: Request, week_start: Optional[str] = None, refresh: bool = False):
    """Calendar-week facts; missing measurements are never replaced with demo values."""
    try:
        import weekly_reports
        if refresh:
            weekly_reports.clear_cache()
        start = weekly_reports.week_start(week_start)
        return JSONResponse(weekly_reports.summary(coach, start, include_weights=True), headers={"Cache-Control": "private, no-store"})
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


def _sleep_access(request, start=None, end=None, required=False):
    import sleep_data
    header = request.headers.get("authorization")
    if not header and not required:
        return None
    try:
        sleep_data.authorize(header)
        return sleep_data.get_summary(start, end)
    except PermissionError as e:
        raise HTTPException(status_code=401, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))


@app.get("/api/health/status")
def health_import_status():
    import sleep_data
    return {"configured": sleep_data.is_configured()}


@app.get("/api/health/setup")
def health_setup_guide():
    return FileResponse(BASE_DIR / "APPLE_HEALTH.md", media_type="text/plain; charset=utf-8")


@app.get("/api/health/sleep")
def get_sleep(request: Request, week_start: Optional[str] = None):
    import weekly_reports
    try:
        start = weekly_reports.week_start(week_start)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return JSONResponse(_sleep_access(request, start, start + timedelta(days=6), required=True),
                        headers={"Cache-Control": "private, no-store"})


@app.get("/api/widgets/weight")
def weight_widget(request: Request):
    import sleep_data
    from health_weights import widget_snapshot
    try:
        sleep_data.authorize(request.headers.get('authorization'))
        return JSONResponse(widget_snapshot(), headers={"Cache-Control": "private, no-store"})
    except PermissionError as e:
        raise HTTPException(status_code=401, detail=str(e))
    except (RuntimeError, OSError) as e:
        raise HTTPException(status_code=503, detail=str(e))


@app.get("/api/widgets/overview")
def overview_widget(request: Request):
    import sleep_data
    from health_weights import widget_snapshot
    import notification_history
    try:
        sleep_data.authorize(request.headers.get('authorization'))
        from concurrent.futures import ThreadPoolExecutor
        # Both documents are independent; don't spend two cloud timeouts in series.
        with ThreadPoolExecutor(max_workers=2) as pool:
            weight = pool.submit(widget_snapshot)
            notifications = pool.submit(notification_history.latest, 3)
            result = {**weight.result(), 'notifications': notifications.result()}
        from datetime import datetime
        from notification_settings import TZ
        result['as_of'] = datetime.now(TZ).isoformat()
        return JSONResponse(result, headers={"Cache-Control": "private, no-store"})
    except PermissionError as e:
        raise HTTPException(status_code=401, detail=str(e))
    except (RuntimeError, OSError) as e:
        raise HTTPException(status_code=503, detail=str(e))


@app.get("/api/widgets/overview/script")
def overview_widget_script():
    return FileResponse(BASE_DIR / 'integrations' / 'scriptable' / 'FitPulse Overview.js',
                        media_type='text/javascript; charset=utf-8', filename='FitPulse Overview.js',
                        headers={"Cache-Control": "no-cache"})


@app.get("/widgets/overview")
def overview_widget_setup():
    return FileResponse(BASE_DIR / 'integrations' / 'scriptable' / 'overview.html', media_type='text/html; charset=utf-8',
                        headers={"Cache-Control": "no-cache"})


@app.get("/api/widgets/weight/script")
def weight_widget_script():
    return FileResponse(BASE_DIR / 'integrations' / 'scriptable' / 'FitPulse Weight.js',
                        media_type='text/javascript; charset=utf-8', filename='FitPulse Weight.js',
                        headers={"Cache-Control": "no-cache"})


@app.get("/widgets/weight")
def weight_widget_setup():
    return FileResponse(BASE_DIR / 'integrations' / 'scriptable' / 'setup.html', media_type='text/html; charset=utf-8',
                        headers={"Cache-Control": "no-cache"})


@app.post("/api/health/sleep")
async def import_sleep(request: Request):
    import sleep_data
    _sleep_access(request, required=True)
    body = await request.body()
    if len(body) > 2_000_000:
        raise HTTPException(status_code=413, detail="Импорт слишком большой; передайте последние 7 дней")
    try:
        result = sleep_data.import_samples(json.loads(body))
        clear_dashboard_cache()
        return result
    except (ValueError, TypeError) as e:
        raise HTTPException(status_code=400, detail=str(e))
    except (OSError, RuntimeError) as e:
        raise HTTPException(status_code=503, detail=str(e))


@app.delete("/api/health/sleep")
def delete_sleep(request: Request):
    import sleep_data
    _sleep_access(request, required=True)
    try:
        sleep_data.delete_data()
        clear_dashboard_cache()
    except (OSError, RuntimeError) as e:
        raise HTTPException(status_code=503, detail=str(e))
    return {"status": "ok"}


@app.get("/api/weekly/image")
def get_weekly_image(request: Request, week_start: Optional[str] = None):
    import weekly_reports
    try:
        start = weekly_reports.week_start(week_start)
        sleep = _sleep_access(request, start, start + timedelta(days=6))
        report = weekly_reports.summary(coach, start, include_weights=True)
        return Response(weekly_reports.render_image(report, sleep), media_type="image/png", headers={
            "Cache-Control": "private, no-store", "Content-Disposition": f'inline; filename="fitpulse-{start}.png"'})
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/weekly/analysis")
def analyze_week(request: Request, week_start: Optional[str] = None, focus: Optional[str] = None):
    import weekly_reports
    import sleep_data
    from trainer_runtime import ask_gemini_ai
    try:
        start = weekly_reports.week_start(week_start)
        sleep = _sleep_access(request, start, start + timedelta(days=6))
        if focus == "sleep":
            if not sleep or not sleep["tracked_nights"]:
                raise HTTPException(status_code=400, detail="За выбранную неделю нет записей сна для разбора.")
            report = weekly_reports.sleep_workout_context(coach, start)
        else:
            report = weekly_reports.summary(coach, start, include_weights=True)
        context = "Факты именно выбранной недели; для разбора используй этот период, а не текущую неделю:\n" + json.dumps(report, ensure_ascii=False)
        context += "\n" + (sleep_data.ai_context(sleep) if sleep else "Пользователь не подключил данные сна. Не делай выводов о его сне.")
        question = ("Разбери сон за выбранную неделю: длительность, регулярность, полноту данных и связь с тренировками. "
                    "Если данных мало, явно скажи об этом. Предложи практичные изменения режима и спроси о самочувствии."
                    if focus == "sleep" else "Разбери выбранную неделю: что получилось, что ограничивает прогресс и три конкретные задачи на следующую.")
        question += " Отделяй факты от предположений, учитывай пропуски данных и неполную неделю. Не приписывай изменение веса потере жира без оснований."
        cached = weekly_reports.cached_analysis(context, question)
        if cached:
            return {"reply": cached, "period_start": start.isoformat(), "cached": True}
        started = time.monotonic()
        reply = ask_gemini_ai(question, force_llm=True, extra_context=context, context_only=True)
        print(f"[WEEKLY-AI] focus={focus or 'week'} elapsed={time.monotonic() - started:.1f}s")
        if not reply or reply.startswith("⚠️"):
            raise HTTPException(status_code=503, detail="ИИ временно недоступен. Картинка и показатели недели доступны отдельно.")
        weekly_reports.remember_analysis(context, question, reply)
        return {"reply": reply, "period_start": start.isoformat(), "cached": False}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

@app.post("/api/sync")
def sync_data():
    """Forces sync with Hevy and YAZIO and schedules 20-min post-workout checkin if due."""
    clear_dashboard_cache()
    try:
        res = coach.storage.sync_all(verbose=False)
        coach.reload(auto_sync=False)
        from weekly_reports import clear_cache
        clear_cache()
        habits_mgr.sync_with_hevy_and_yazio(coach)
        clear_dashboard_cache()

        # Check if latest workout needs 20-minute post-workout checkin
        try:
            from trainer_runtime import load_pending_checkin, save_pending_checkin, load_workout_tracker, save_workout_tracker
            from analyzer import parse_iso
            latest_w = coach.analyzer.get_latest_workout()
            if latest_w:
                w_id = latest_w.get("id")
                w_title = latest_w.get("title", "Тренировка")
                end_iso = latest_w.get("end_time")
                end_dt = parse_iso(end_iso) if end_iso else None
                now_ts = time.time()

                if end_dt and (0 <= (now_ts - end_dt.timestamp()) / 3600 <= 24):
                    pending = load_pending_checkin()
                    tracker = load_workout_tracker()
                    already_prompted = (
                        (tracker.get("last_prompted_id") == w_id) or
                        (pending.get("workout_id") == w_id and pending.get("prompt_sent"))
                    )
                    if not already_prompted:
                        target_due = end_dt.timestamp() + (20 * 60)
                        if target_due < now_ts:
                            target_due = now_ts + 3  # Ended > 20 min ago, trigger prompt right away
                        new_pending = {
                            "workout_id": w_id,
                            "workout_title": w_title,
                            "end_time": end_iso,
                            "due_time": target_due,
                            "prompt_sent": False,
                            "pwa_notified": False,
                            "responded": False
                        }
                        save_pending_checkin(new_pending)
                        tracker["last_prompted_id"] = w_id
                        save_workout_tracker(tracker)
        except Exception as ce:
            print(f"Post-workout checkin schedule note in sync: {ce}")

        return {"status": "ok", "synced": res}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/api/habits")
def get_habits():
    """Return local marks immediately; dashboard and explicit sync refresh integrations."""
    habits = habits_mgr.get_habits()
    return {
        "habits": habits,
        "today_summary": habits_mgr.get_habits_ai_summary()
    }

@app.post("/api/habits/toggle")
def toggle_habit(req: ToggleHabitRequest):
    """Toggles completion of habit for given date and updates streak."""
    try:
        updated = habits_mgr.toggle_day(req.habit_id, req.date)
        return {"status": "ok", "habit": updated, "habits": habits_mgr.get_habits()}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

@app.post("/api/habits")
def create_habit(req: CreateHabitRequest):
    """Creates a new habit in tracker."""
    try:
        h = habits_mgr.add_habit(req.title, req.category, req.target_days or 7)
        return {"status": "ok", "habit": h, "habits": habits_mgr.get_habits()}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

@app.delete("/api/habits/{habit_id}")
def delete_habit(habit_id: str):
    """Deletes habit from tracker."""
    habits_mgr.delete_habit(habit_id)
    return {"status": "ok", "habits": habits_mgr.get_habits()}

@app.put("/api/habits/{habit_id}")
def edit_habit(habit_id: str, req: EditHabitRequest):
    """Edits habit details."""
    try:
        h = habits_mgr.edit_habit(habit_id, req.title, req.category, req.target_days)
        return {"status": "ok", "habit": h, "habits": habits_mgr.get_habits()}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

class YazioCustomProductInput(BaseModel):
    name: str
    kcal_per_100g: float
    protein_per_100g: float
    fat_per_100g: float
    carbs_per_100g: float
    base_unit: str = "g"
    producer: Optional[str] = "Домашнее"
    portion_g: Optional[float] = None
    fiber_per_100g: Optional[float] = None
    sugar_per_100g: Optional[float] = None
    add_to_favorites: bool = True


@app.get("/api/yazio/products")
def list_yazio_custom_products():
    if not coach.yazio.is_configured():
        raise HTTPException(status_code=503, detail="YAZIO не подключён на сервере.")
    try:
        return {"product_ids": coach.yazio.list_custom_products()}
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e))


@app.post("/api/yazio/products")
def create_yazio_custom_product(req: YazioCustomProductInput):
    if not coach.yazio.is_configured():
        raise HTTPException(status_code=503, detail="YAZIO не подключён на сервере.")
    try:
        return coach.yazio.create_custom_product(
            name=req.name,
            kcal_per_100g=req.kcal_per_100g,
            protein_per_100g=req.protein_per_100g,
            fat_per_100g=req.fat_per_100g,
            carbs_per_100g=req.carbs_per_100g,
            base_unit=req.base_unit,
            producer=req.producer,
            portion_g=req.portion_g,
            fiber_per_100g=req.fiber_per_100g,
            sugar_per_100g=req.sugar_per_100g,
            add_to_favorites=req.add_to_favorites,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e))


@app.delete("/api/yazio/products/{product_id}")
def delete_yazio_custom_product(product_id: str):
    if not coach.yazio.is_configured():
        raise HTTPException(status_code=503, detail="YAZIO не подключён на сервере.")
    try:
        coach.yazio.delete_custom_product(product_id)
        return {"deleted": True, "product_id": product_id}
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e))


@app.post("/api/chat")
def chat_with_coach(req: ChatRequest, request: Request):
    """Processes messages to AI coach with full real-time athlete context and habits."""
    user_msg = req.message.strip()
    if not user_msg:
        raise HTTPException(status_code=400, detail="Message cannot be empty")
    sleep = _sleep_access(request)

    # Refresh habits sync so AI has 100% up-to-date state
    try:
        habits_mgr.sync_with_hevy_and_yazio(coach)
    except Exception as e:
        print(f"Habit sync in chat note: {e}")

    from daily_review import is_workout_checkin, recent_checkin
    pending = None
    workout_feedback = is_workout_checkin(user_msg)
    # Only an actual workout reply acknowledges a pending checkin.
    try:
        from trainer_runtime import load_pending_checkin, save_pending_checkin
        pending = load_pending_checkin()
        workout_feedback = is_workout_checkin(user_msg, pending)
        if workout_feedback and recent_checkin(pending) and not pending.get("responded"):
            pending["responded"] = True
            pending["last_user_feedback"] = user_msg
            pending["last_feedback_time"] = time.time()
            save_pending_checkin(pending)
    except Exception as pe:
        print(f"Pending checkin response note: {pe}")

    try:
        from trainer_runtime import ask_gemini_ai
        import sleep_data
        sleep_context = sleep_data.ai_context(sleep) if sleep else ""
        if workout_feedback:
            from trainer_runtime import analyze_post_workout_feedback
            from daily_review import collect_daily_review
            daily_context, reading_progress = collect_daily_review(coach, habits_mgr, books_mgr)
            ai_reply = analyze_post_workout_feedback(user_msg, pending.get("workout_id") if recent_checkin(pending) else None,
                daily_context=daily_context, reading_progress=reading_progress, extra_context=sleep_context)
        else:
            ai_reply = ask_gemini_ai(user_msg, force_llm=True, history=req.history, extra_context=sleep_context)
        return {"reply": ai_reply}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"AI generation error: {str(e)}")

class CoachMemoryInput(BaseModel):
    text: str


@app.get("/api/chat/memory")
def get_coach_memory(request: Request):
    import sleep_data
    if sleep_data.is_configured():
        _sleep_access(request, required=True)
    from coach_memory import read_memory
    try:
        return JSONResponse(read_memory(), headers={"Cache-Control": "private, no-store"})
    except Exception:
        raise HTTPException(503, 'Не удалось загрузить память тренера. Повтори позже.') from None


@app.put("/api/chat/memory")
def put_coach_memory(req: CoachMemoryInput, request: Request):
    import sleep_data
    if sleep_data.is_configured():
        _sleep_access(request, required=True)
    from coach_memory import save_memory
    try:
        return save_memory(req.text)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    except Exception:
        raise HTTPException(503, 'Память не сохранена. Повтори позже.') from None

@app.get("/api/chat/history")
def get_chat_history(request: Request):
    import sleep_data
    if sleep_data.is_configured():
        _sleep_access(request, required=True)
    from chat_store import read_history
    try:
        return JSONResponse({"messages": read_history()}, headers={"Cache-Control": "private, no-store"})
    except Exception:
        raise HTTPException(503, 'Не удалось загрузить историю чата') from None


@app.post("/api/chat/history")
def save_chat_history(req: Dict[str, Any], request: Request):
    import sleep_data
    if sleep_data.is_configured():
        _sleep_access(request, required=True)
    from chat_store import save_history
    try:
        return {"status": "ok", "messages": save_history(req.get('messages', []), clear=req.get('clear') is True)}
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    except Exception:
        raise HTTPException(503, 'История не сохранена. Повтори позже.') from None


@app.post('/api/scheduler/tick')
def scheduler_tick(request: Request):
    from app_runtime import authorize_scheduler, run_pending_tasks
    if not authorize_scheduler(request.headers.get('authorization')):
        raise HTTPException(401, 'Неверный ключ планировщика')
    return {"status": run_pending_tasks(wait_for_sync=True)}


class EveningTestInput(BaseModel):
    request_id: str


@app.post('/api/chat/evening/test')
def test_evening_report(req: EveningTestInput, request: Request):
    import sleep_data
    if sleep_data.is_configured():
        _sleep_access(request, required=True)
    from uuid import UUID
    try:
        request_id = str(UUID(req.request_id))
    except ValueError:
        raise HTTPException(422, 'Некорректный номер запроса') from None
    from evening_report import dispatch_evening_report
    from notification_settings import TZ
    from chat_store import read_history
    report_id = 'evening-test-' + request_id
    try:
        accepted = dispatch_evening_report(datetime.now(TZ), report_id=report_id)
        message = next((m for m in read_history() if m.get('id') == report_id), None)
        if not message:
            raise RuntimeError('Report busy')
        return {"message": message, "push_accepted": accepted}
    except Exception:
        raise HTTPException(503, 'Не удалось отправить тестовый отчёт. Повтори попытку.') from None


# ==================== NOTIFICATIONS ENDPOINTS ====================

@app.get("/api/notifications/checkin")
def get_checkin_notification():
    """Checks if 20-min post-workout checkin is due or pending for PWA."""
    try:
        from trainer_runtime import load_pending_checkin
        pending = load_pending_checkin()
        if not pending:
            return {"should_notify": False, "pending": False}

        w_id = pending.get("workout_id")
        w_title = pending.get("workout_title", "Тренировка")
        due_time = pending.get("due_time", 0)
        from notification_settings import get_settings, checkin_due_time
        preferences = get_settings()
        if not preferences["checkin"]["enabled"]:
            return {"should_notify": False, "pending": False}
        due_time = checkin_due_time(pending, preferences)
        pwa_notified = pending.get("pwa_notified", False)
        responded = pending.get("responded", False)

        now_ts = time.time()

        # If already responded or workout is too old (> 8 hours ago), no notification
        if responded or (now_ts - due_time > 8 * 3600):
            return {"should_notify": False, "pending": False}

        if now_ts >= due_time:
            return {
                "should_notify": not pwa_notified,
                "pending": True,
                "is_due": True,
                "seconds_left": 0,
                "notification": {
                    "id": f"workout_{w_id}",
                    "title": "Ну чё, как тренировка? 💪",
                    "body": f"После тренировки «{w_title}» прошло {preferences['checkin']['delay_minutes']} мин. Расскажи, как самочувствие!",
                    "workout_id": w_id,
                    "workout_title": w_title,
                    "prompt": f"Я закончил тренировку «{w_title}». Давай разберем, как самочувствие, как зашли веса и восстановление!"
                }
            }
        else:
            seconds_left = max(1, int(due_time - now_ts))
            return {
                "should_notify": False,
                "pending": True,
                "is_due": False,
                "seconds_left": seconds_left,
                "workout_title": w_title
            }
    except Exception as e:
        return {"should_notify": False, "pending": False, "error": str(e)}

@app.post("/api/notifications/ack")
def ack_notification():
    """Marks pending checkin notification as seen/notified in PWA."""
    try:
        from trainer_runtime import load_pending_checkin, save_pending_checkin
        pending = load_pending_checkin()
        if pending:
            pending["pwa_notified"] = True
            pending["pwa_notified_time"] = time.time()
            save_pending_checkin(pending)
            return {"status": "ok"}
    except Exception as e:
        return {"status": "error", "error": str(e)}
    return {"status": "ok"}

@app.get("/api/notifications/vapid_key")
def get_vapid_key():
    """Returns public VAPID key for browser Web Push subscription."""
    from push_service import get_public_vapid_key
    return {"public_key": get_public_vapid_key()}

@app.get("/api/notifications/settings")
def notification_preferences():
    from notification_settings import get_settings, schedule_status
    settings = get_settings()
    return {"settings": settings, "timezone": "Asia/Omsk", "schedule": schedule_status(settings)}

@app.post("/api/notifications/settings")
def update_notification_preferences(req: Dict[str, Any]):
    from notification_settings import save_settings, schedule_status
    try:
        settings = save_settings(req)
        return {"status": "ok", "settings": settings, "timezone": "Asia/Omsk", "schedule": schedule_status(settings)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except (RuntimeError, OSError) as exc:
        raise HTTPException(status_code=503, detail="Не удалось сохранить расписание. Повторите попытку.") from exc

@app.post("/api/notifications/subscribe")
def subscribe_push(req: Dict[str, Any]):
    """Registers browser Web Push subscription (APNs on iOS)."""
    from push_service import add_subscription
    success = add_subscription(req)
    if not success:
        raise HTTPException(status_code=400, detail="Некорректная push-подписка")
    return {"status": "ok"}

def _custom_reminder_result(operation=None, *args):
    from custom_reminders import list_reminders
    try:
        if operation:
            operation(*args)
        return {"status": "ok", "reminders": list_reminders(), "timezone": "Asia/Omsk"}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Напоминание не найдено") from exc
    except (OSError, RuntimeError) as exc:
        raise HTTPException(status_code=503, detail="Не удалось сохранить напоминания. Повторите попытку.") from exc

@app.get("/api/notifications/reminders")
def custom_notification_list():
    return _custom_reminder_result()

@app.post("/api/notifications/reminders")
def custom_notification_create(req: Dict[str, Any]):
    from custom_reminders import create_reminder
    return _custom_reminder_result(create_reminder, req)

@app.put("/api/notifications/reminders/{reminder_id}")
def custom_notification_update(reminder_id: str, req: Dict[str, Any]):
    from custom_reminders import update_reminder
    return _custom_reminder_result(update_reminder, reminder_id, req)

@app.delete("/api/notifications/reminders/{reminder_id}")
def custom_notification_delete(reminder_id: str):
    from custom_reminders import delete_reminder
    return _custom_reminder_result(delete_reminder, reminder_id)

@app.post("/api/notifications/unsubscribe")
def unsubscribe_push(req: Dict[str, Any]):
    from push_service import remove_subscription
    endpoint = req.get("endpoint")
    if not isinstance(endpoint, str) or not endpoint:
        raise HTTPException(status_code=400, detail="Не указан endpoint подписки")
    remove_subscription(endpoint)
    return {"status": "ok"}

@app.post("/api/notifications/test_push")
def test_push(req: Dict[str, Any]):
    """Test only the requesting device; do not overwrite a real workout check-in."""
    from push_service import load_subscriptions, send_push_notification
    endpoint = req.get("endpoint")
    if not isinstance(endpoint, str) or not any(s.get("endpoint") == endpoint for s in load_subscriptions()):
        raise HTTPException(status_code=404, detail="Подписка не найдена. Включите уведомления заново.")
    delay = req.get("delay_seconds", 0)
    if type(delay) is not int or delay not in (0, 60, 2100):
        raise HTTPException(status_code=400, detail="Выберите тест сейчас, через 1 или через 35 минут")
    if delay:
        from push_test_queue import schedule_test
        try:
            job = schedule_test(endpoint, delay)
        except (RuntimeError, OSError) as exc:
            raise HTTPException(status_code=503, detail="Не удалось сохранить отложенный тест. Повторите попытку.") from exc
        return {"status": "ok", "scheduled": True, "due_at": job["due_at"]}
    sent = send_push_notification("FitPulse: тест уведомлений", "Push-уведомления подключены!", url="/", endpoint=endpoint, tag="fitpulse-test")
    return {"status": "ok" if sent else "error", "sent": sent,
            "detail": "Push-сервис не принял уведомление. Проверьте ключи и журналы сервера." if not sent else "Push-сервис принял уведомление"}

@app.post("/api/notifications/test_push/status")
def pending_push_test(req: Dict[str, Any]):
    from push_test_queue import test_status
    endpoint = req.get("endpoint")
    if not isinstance(endpoint, str) or not endpoint:
        raise HTTPException(status_code=400, detail="Не указана подписка устройства")
    return {"status": "ok", "pending": test_status(endpoint)}

@app.post("/api/notifications/test_push/cancel")
def cancel_pending_push_test(req: Dict[str, Any]):
    from push_test_queue import cancel_test
    endpoint = req.get("endpoint")
    if not isinstance(endpoint, str) or not endpoint:
        raise HTTPException(status_code=400, detail="Не указана подписка устройства")
    try:
        cancel_test(endpoint)
    except (RuntimeError, OSError) as exc:
        raise HTTPException(status_code=503, detail="Не удалось отменить тест. Повторите попытку.") from exc
    return {"status": "ok"}

@app.post("/api/notifications/test_checkin")
def trigger_test_checkin(delay_seconds: int = 3):
    """Triggers or schedules a test 20-min checkin prompt for debugging/testing in PWA and sends real Web Push."""
    try:
        from trainer_runtime import save_pending_checkin
        w_title = "Жим лежа (Грудь/Трицепс)"
        if coach.workouts:
            w_title = coach.workouts[0].get("title", w_title)

        target_due = time.time() + max(1, delay_seconds)
        new_pending = {
            "workout_id": f"test_{int(time.time())}",
            "workout_title": w_title,
            "end_time": datetime.now(timezone(timedelta(hours=6))).isoformat(),
            "due_time": target_due,
            "prompt_sent": False,
            "pwa_notified": False,
            "responded": False
        }
        save_pending_checkin(new_pending)

        # Trigger background real Web Push via APNs after delay_seconds
        def async_push_worker():
            time.sleep(max(1, delay_seconds))
            try:
                from push_service import send_push_notification
                send_push_notification(
                    title="Ну чё, как тренировка? 💪",
                    body=f"Прошло 20 минут после «{w_title}». Самое время зафиксировать ощущения!",
                    url="/?tab=chat"
                )
            except Exception as pe:
                print(f"[Push] Test async push note: {pe}")

        threading.Thread(target=async_push_worker, daemon=True).start()

        return {
            "status": "ok",
            "message": f"Тестовое уведомление «Ну чё, как тренировка?» запланировано через {delay_seconds} сек.",
            "due_in_seconds": delay_seconds,
            "workout_title": w_title
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

# ==================== BOOKS / LIBRARY ENDPOINTS ====================

@app.get("/api/books")
def get_books():
    """Returns library books and reading stats."""
    return {
        "books": books_mgr.get_books(),
        "stats": books_mgr.get_stats()
    }

@app.post("/api/books")
def create_book(req: CreateBookRequest):
    """Creates a new book in athlete's library."""
    try:
        b = books_mgr.add_book(
            title=req.title,
            author=req.author,
            category=req.category or "Саморазвитие",
            total_pages=req.total_pages or 300,
            status=req.status or "reading",
            current_page=req.current_page or 0,
            rating=req.rating,
            notes=req.notes,
            catalog=req.catalog.model_dump() if req.catalog else None,
            cover_image=req.cover_image
        )
        return {"status": "ok", "book": b, "books": books_mgr.get_books(), "stats": books_mgr.get_stats()}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

@app.put("/api/books/{book_id}")
def update_book(book_id: str, req: UpdateBookRequest):
    """Updates book progress, rating, notes, or reading status."""
    try:
        b = books_mgr.update_book(
            book_id=book_id,
            title=req.title,
            author=req.author,
            category=req.category,
            status=req.status,
            current_page=req.current_page,
            total_pages=req.total_pages,
            rating=req.rating,
            notes=req.notes,
            catalog=req.catalog.model_dump() if req.catalog else None,
            cover_image=req.cover_image
        )
        return {
            "status": "ok",
            "book": b,
            "books": books_mgr.get_books(),
            "stats": books_mgr.get_stats(),
            "habits": habits_mgr.get_habits()
        }
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

@app.post("/api/books/{book_id}/progress")
def record_reading_session(book_id: str, req: ReadingSessionRequest):
    """Logs pages read today, updates book, and auto-marks reading habit."""
    try:
        b = books_mgr.record_reading_session(book_id, req.pages_read)
        return {
            "status": "ok",
            "book": b,
            "books": books_mgr.get_books(),
            "stats": books_mgr.get_stats(),
            "habits": habits_mgr.get_habits()
        }
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

@app.delete("/api/books/{book_id}")
def delete_book(book_id: str):
    """Removes a book from the library."""
    books_mgr.delete_book(book_id)
    return {"status": "ok", "books": books_mgr.get_books(), "stats": books_mgr.get_stats()}

class SyncBooksPayload(BaseModel):
    books: List[Dict[str, Any]]

class RestoreBackupPayload(BaseModel):
    media: Optional[List[MediaBackupItem]] = None
    books: Optional[List[Dict[str, Any]]] = None
    habits: Optional[List[Dict[str, Any]]] = None

@app.post("/api/books/sync_all")
def sync_all_books(req: SyncBooksPayload):
    """Syncs/restores full library from client-side persistent storage."""
    try:
        if req.books:
            books_mgr._save(req.books)
        return {"status": "ok", "books": books_mgr.get_books(), "stats": books_mgr.get_stats()}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

@app.get("/api/backup")
def get_backup():
    """Exports full JSON backup of athlete's library and habits."""
    return {
        "timestamp": datetime.now(TZ_GMT6).isoformat(),
        "books": books_mgr.get_books(),
        "habits": habits_mgr.get_habits(),
        "media": media_store.items()
    }

@app.post("/api/restore")
def restore_backup(req: RestoreBackupPayload):
    """Restores library and habits from JSON backup."""
    if req.media is not None:
        media_store.restore(RestoreMediaInput(items=req.media))
    if req.books is not None:
        books_mgr._save(req.books)
    if req.habits is not None:
        habits_mgr._save(req.habits)
    return {
        "status": "ok",
        "books": books_mgr.get_books(),
        "stats": books_mgr.get_stats(),
        "habits": habits_mgr.get_habits()
    }



class EveningScheduleInput(BaseModel):
    run_at: datetime
    review_date: date


@app.post('/api/chat/evening/schedule-test')
def schedule_evening_test(req: EveningScheduleInput, request: Request):
    _sleep_access(request, required=True)
    from notification_settings import TZ
    from evening_report import schedule_test
    now = datetime.now(TZ)
    if req.run_at.tzinfo is None or not 0 < (req.run_at - now).total_seconds() <= 86400:
        raise HTTPException(422, 'Выбери время в пределах следующих 24 часов.')
    if req.review_date > now.date() or (now.date() - req.review_date).days > 1:
        raise HTTPException(422, 'Можно проверить итоги сегодня или вчера.')
    run_at = req.run_at.astimezone(TZ)
    review_at = datetime.combine(req.review_date, datetime.min.time(), tzinfo=TZ).replace(hour=23, minute=59)
    identifier = schedule_test(run_at, review_at)
    return {'id': identifier, 'run_at': run_at.isoformat(), 'review_date': req.review_date.isoformat()}


@app.post("/api/telegram/webhook")
async def telegram_webhook(request: Request):
    from telegram_bot import process_webhook_update
    body = await request.body()
    secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token")
    try:
        handled = process_webhook_update(body, secret)
    except PermissionError:
        raise HTTPException(status_code=403, detail="Forbidden")
    return {"ok": handled}


# Mount static frontend files if built
frontend_dist = Path(__file__).parent / "frontend" / "dist"
@app.get("/sw.js", include_in_schema=False)
def service_worker():
    return FileResponse(frontend_dist / "sw.js", media_type="application/javascript",
                        headers={"Cache-Control": "no-cache", "Service-Worker-Allowed": "/"})

if frontend_dist.exists():
    app.mount("/", StaticFiles(directory=str(frontend_dist), html=True), name="frontend")
else:
    @app.get("/", include_in_schema=False)
    def root_status():
        return HTMLResponse(_LOCKED_LANDING_HTML, status_code=200)
