"""Smart personal Python / coding study time tracker.

Features:
- Manual focus sprints (25/45/60m or free timer) with anti-forget cap & duration override.
- Smart Windows PC auto-tracker sync with retroactive AFK rollback (zero phantom hours).
- Focus Score (0-100%), Deep Work longest block, distraction counter, auto-extracted topics/files.
- Python Developer progression levels (Lvl 1 -> Lvl 7) + auto-closing 'coding' habit on goal hit.
"""
from __future__ import annotations

import copy
import json
from datetime import date, datetime, timedelta, timezone
from threading import RLock
from typing import Any, Dict, List, Optional
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from cloud_storage import get_cloud_data, is_cloud_configured, set_cloud_data
from config import DATA_DIR

TZ_OMSK = timezone(timedelta(hours=6))
CLOUD_KEY = "fitpulse_study_tracker"
LOCAL_FILE = DATA_DIR / "study_tracker.json"
DEFAULT_GOAL_MINUTES = 30
MIN_SAVE_SESSION_SECONDS = 10
MAX_HEARTBEAT_DELTA_SECONDS = 600
MAX_MANUAL_TIMER_SECONDS = 3 * 3600  # Hard safety cap so a forgotten iPhone timer never logs 8h
PC_ACTIVE_WINDOW_SECONDS = 120
PC_AFK_DISPLAY_WINDOW_SECONDS = 900  # Show "ПК на паузе (AFK)" badge up to 15m after AFK

PYTHON_LEVELS = [
    (1, 0, "Hello, World!"),
    (2, 5 * 3600, "Синтаксис и циклы"),
    (3, 15 * 3600, "Функции и структуры"),
    (4, 35 * 3600, "ООП и модули"),
    (5, 70 * 3600, "Junior Python"),
    (6, 120 * 3600, "Уверенный практик"),
    (7, 200 * 3600, "Python-инженер"),
]


def _now_omsk() -> datetime:
    return datetime.now(TZ_OMSK)


def _today_iso(now: Optional[datetime] = None) -> str:
    return (now or _now_omsk()).date().isoformat()


def _parse_iso_dt(raw: Any) -> Optional[datetime]:
    if not isinstance(raw, str) or not raw.strip():
        return None
    try:
        dt = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=TZ_OMSK)
        return dt.astimezone(TZ_OMSK)
    except ValueError:
        return None


def _week_start_iso(week_start: Optional[str], today: date) -> date:
    if week_start:
        try:
            d = date.fromisoformat(week_start.strip()[:10])
            return d - timedelta(days=d.weekday())
        except ValueError:
            pass
    return today - timedelta(days=today.weekday())


def _compute_level(total_seconds: int) -> Dict[str, Any]:
    sec = max(0, int(total_seconds))
    cur_lvl, cur_min_sec, cur_title = PYTHON_LEVELS[0]
    next_sec: Optional[int] = None
    next_title: Optional[str] = None
    for idx, (lvl, req_sec, title) in enumerate(PYTHON_LEVELS):
        if sec >= req_sec:
            cur_lvl, cur_min_sec, cur_title = lvl, req_sec, title
            if idx + 1 < len(PYTHON_LEVELS):
                next_sec = PYTHON_LEVELS[idx + 1][1]
                next_title = PYTHON_LEVELS[idx + 1][2]
            else:
                next_sec = None
                next_title = None
    if next_sec is None:
        return {
            "level": cur_lvl,
            "title": cur_title,
            "next_title": None,
            "progress_pct": 100,
            "seconds_to_next": 0,
        }
    span = max(1, next_sec - cur_min_sec)
    pct = int(round(max(0.0, min(100.0, ((sec - cur_min_sec) / span) * 100.0))))
    return {
        "level": cur_lvl,
        "title": cur_title,
        "next_title": next_title,
        "progress_pct": pct,
        "seconds_to_next": max(0, next_sec - sec),
    }


def _compute_focus_score(
    *,
    pc_auto_seconds: int,
    active_input_seconds: int,
    video_seconds: int,
    distractions: int,
    longest_block_seconds: int,
) -> Optional[int]:
    if pc_auto_seconds < 60:
        return None
    effective_coding = max(0, pc_auto_seconds - video_seconds)
    if effective_coding >= 60:
        ratio = active_input_seconds / max(1, effective_coding)
        input_comp = min(1.0, ratio / 0.35)
    else:
        # Pure Python video lesson mode
        input_comp = 0.88
    hours = max(0.25, pc_auto_seconds / 3600.0)
    dist_per_hour = distractions / hours
    penalty = min(45.0, max(0.0, (dist_per_hour - 1.5) * 4.5))
    bonus = 8.0 if longest_block_seconds >= 2400 else (5.0 if longest_block_seconds >= 1200 else 0.0)
    score = 55.0 + input_comp * 40.0 + bonus - penalty
    return int(round(max(25.0, min(100.0, score))))


def _empty_state() -> Dict[str, Any]:
    return {
        "daily_goal_minutes": DEFAULT_GOAL_MINUTES,
        "active_timer": None,
        "days": {},
        "last_pc_heartbeat": None,
        "pc_devices": {},
        "seen_heartbeats": [],
    }


def _empty_day() -> Dict[str, Any]:
    return {
        "pc_auto_seconds": 0,
        "manual_seconds": 0,
        "active_input_seconds": 0,
        "video_seconds": 0,
        "distractions": 0,
        "longest_block_seconds": 0,
        "sources": {},
        "topics": {},
        "sessions": [],
    }


class TimerStartInput(BaseModel):
    topic: str = Field(default="Python", max_length=120)
    planned_minutes: Optional[int] = Field(default=None, ge=5, le=180)


class TimerStopInput(BaseModel):
    topic: Optional[str] = Field(default=None, max_length=120)
    override_minutes: Optional[float] = Field(default=None, gt=0, le=360)


class ManualLogInput(BaseModel):
    minutes: float = Field(gt=0, le=720)
    date: Optional[str] = Field(default=None, max_length=16)
    topic: str = Field(default="Python", max_length=120)


class GoalInput(BaseModel):
    daily_goal_minutes: int = Field(ge=5, le=480)


class PcHeartbeatInput(BaseModel):
    delta_seconds: int = Field(ge=0, le=MAX_HEARTBEAT_DELTA_SECONDS)
    active_input_seconds: int = Field(default=0, ge=0, le=MAX_HEARTBEAT_DELTA_SECONDS)
    distractions: int = Field(default=0, ge=0, le=50)
    deep_block_seconds: int = Field(default=0, ge=0, le=12 * 3600)
    app: str = Field(default="PC", max_length=80)
    device: Optional[str] = Field(default=None, max_length=60)
    topic: Optional[str] = Field(default=None, max_length=80)
    title: str = Field(default="", max_length=200)
    tracking: bool = True
    idle: bool = False
    mode: str = Field(default="coding", max_length=20)
    date: Optional[str] = Field(default=None, max_length=16)
    heartbeat_id: Optional[str] = Field(default=None, max_length=80)


class StudyTracker:
    def __init__(self) -> None:
        self.lock = RLock()

    def _load(self) -> Dict[str, Any]:
        data = None
        if is_cloud_configured():
            try:
                data = get_cloud_data(CLOUD_KEY)
            except Exception as err:
                print(f"[StudyTracker] Cloud read note: {type(err).__name__}")
        if not isinstance(data, dict) and LOCAL_FILE.exists():
            try:
                data = json.loads(LOCAL_FILE.read_text(encoding="utf-8"))
            except Exception:
                data = None
        state = _empty_state()
        if isinstance(data, dict):
            goal = data.get("daily_goal_minutes")
            if isinstance(goal, int) and 5 <= goal <= 480:
                state["daily_goal_minutes"] = goal
            if isinstance(data.get("active_timer"), dict):
                state["active_timer"] = copy.deepcopy(data["active_timer"])
            if isinstance(data.get("days"), dict):
                state["days"] = copy.deepcopy(data["days"])
            if isinstance(data.get("last_pc_heartbeat"), dict):
                state["last_pc_heartbeat"] = copy.deepcopy(data["last_pc_heartbeat"])
            if isinstance(data.get("pc_devices"), dict):
                state["pc_devices"] = copy.deepcopy(data["pc_devices"])
            if isinstance(data.get("seen_heartbeats"), list):
                state["seen_heartbeats"] = list(data["seen_heartbeats"])[-80:]
        return state

    def _save(self, state: Dict[str, Any]) -> None:
        days = state.get("days")
        if isinstance(days, dict) and len(days) > 400:
            keep = sorted(days.keys())[-400:]
            state["days"] = {k: days[k] for k in keep}
        if isinstance(state.get("seen_heartbeats"), list) and len(state["seen_heartbeats"]) > 80:
            state["seen_heartbeats"] = state["seen_heartbeats"][-80:]

        saved_cloud = False
        if is_cloud_configured():
            try:
                saved_cloud = bool(set_cloud_data(CLOUD_KEY, state))
            except Exception as err:
                print(f"[StudyTracker] Cloud write note: {type(err).__name__}")

        try:
            LOCAL_FILE.parent.mkdir(parents=True, exist_ok=True)
            tmp = LOCAL_FILE.with_suffix(".tmp")
            tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
            tmp.replace(LOCAL_FILE)
        except OSError:
            if not saved_cloud:
                raise

    def _get_day(self, state: Dict[str, Any], date_iso: str) -> Dict[str, Any]:
        days = state.setdefault("days", {})
        raw = days.get(date_iso)
        if not isinstance(raw, dict):
            raw = _empty_day()
            days[date_iso] = raw
        raw.setdefault("pc_auto_seconds", 0)
        raw.setdefault("manual_seconds", 0)
        raw.setdefault("active_input_seconds", 0)
        raw.setdefault("video_seconds", 0)
        raw.setdefault("distractions", 0)
        raw.setdefault("longest_block_seconds", 0)
        if not isinstance(raw.get("sources"), dict):
            raw["sources"] = {}
        if not isinstance(raw.get("topics"), dict):
            raw["topics"] = {}
        if not isinstance(raw.get("sessions"), list):
            raw["sessions"] = []
        return raw

    def _active_timer_elapsed(self, timer: Optional[Dict[str, Any]], now: datetime) -> int:
        if not isinstance(timer, dict):
            return 0
        acc = max(0, int(timer.get("accumulated_seconds") or 0))
        if timer.get("paused"):
            return min(MAX_MANUAL_TIMER_SECONDS, acc)
        started = _parse_iso_dt(timer.get("started_at"))
        if not started:
            return min(MAX_MANUAL_TIMER_SECONDS, acc)
        running = max(0, int((now - started).total_seconds()))
        return min(MAX_MANUAL_TIMER_SECONDS, acc + running)

    def _sync_coding_habit_if_goal_met(self, state: Dict[str, Any], date_iso: str) -> bool:
        day = self._get_day(state, date_iso)
        total_sec = int(day.get("pc_auto_seconds") or 0) + int(day.get("manual_seconds") or 0)
        goal_sec = int(state.get("daily_goal_minutes") or DEFAULT_GOAL_MINUTES) * 60
        if total_sec < goal_sec:
            return False
        try:
            from habits_manager import HabitsManager
            return HabitsManager().mark_coding_completed(date_iso)
        except Exception as err:
            print(f"[StudyTracker] Habit sync note: {type(err).__name__}")
            return False

    def _day_total_seconds(self, day_obj: Optional[Dict[str, Any]]) -> int:
        if not isinstance(day_obj, dict):
            return 0
        return max(0, int(day_obj.get("pc_auto_seconds") or 0)) + max(0, int(day_obj.get("manual_seconds") or 0))

    def _compute_streaks(self, state: Dict[str, Any], today: date) -> tuple[int, int]:
        days = state.get("days") or {}
        goal_sec = int(state.get("daily_goal_minutes") or DEFAULT_GOAL_MINUTES) * 60
        qualified = sorted(
            d for d, obj in days.items()
            if self._day_total_seconds(obj) >= goal_sec
        )
        qualified_set = set(qualified)

        cur = 0
        cursor = today
        if cursor.isoformat() in qualified_set:
            while cursor.isoformat() in qualified_set:
                cur += 1
                cursor -= timedelta(days=1)
        elif (today - timedelta(days=1)).isoformat() in qualified_set:
            cursor = today - timedelta(days=1)
            while cursor.isoformat() in qualified_set:
                cur += 1
                cursor -= timedelta(days=1)

        best = 0
        run = 0
        prev_d: Optional[date] = None
        for d_iso in qualified:
            try:
                cur_d = date.fromisoformat(d_iso)
            except ValueError:
                continue
            if prev_d is not None and (cur_d - prev_d).days == 1:
                run += 1
            else:
                run = 1
            if run > best:
                best = run
            prev_d = cur_d
        return cur, max(best, cur)

    def _format_day(self, date_iso: str, day_obj: Optional[Dict[str, Any]], goal_sec: int) -> Dict[str, Any]:
        obj = day_obj if isinstance(day_obj, dict) else _empty_day()
        pc_sec = max(0, int(obj.get("pc_auto_seconds") or 0))
        man_sec = max(0, int(obj.get("manual_seconds") or 0))
        total_sec = pc_sec + man_sec
        active_in = max(0, int(obj.get("active_input_seconds") or 0))
        video_sec = max(0, int(obj.get("video_seconds") or 0))
        distractions = max(0, int(obj.get("distractions") or 0))
        longest_block = max(0, int(obj.get("longest_block_seconds") or 0))

        raw_sources = obj.get("sources") if isinstance(obj.get("sources"), dict) else {}
        sources = sorted(
            [
                {"label": str(k), "seconds": max(0, int(v or 0))}
                for k, v in raw_sources.items()
                if int(v or 0) > 0
            ],
            key=lambda x: -x["seconds"],
        )[:8]

        raw_topics = obj.get("topics") if isinstance(obj.get("topics"), dict) else {}
        topics = sorted(
            [
                {"label": str(k), "seconds": max(0, int(v or 0))}
                for k, v in raw_topics.items()
                if int(v or 0) > 0
            ],
            key=lambda x: -x["seconds"],
        )[:8]

        sessions = list(obj.get("sessions") or [])
        sessions.sort(key=lambda s: str(s.get("ended_at") or s.get("started_at") or ""), reverse=True)

        # If manual sessions were logged, longest_block can also reflect a single manual focus block
        for s in sessions:
            s_sec = max(0, int(s.get("seconds") or 0))
            if s_sec > longest_block:
                longest_block = s_sec

        focus_score = _compute_focus_score(
            pc_auto_seconds=pc_sec,
            active_input_seconds=active_in,
            video_seconds=video_sec,
            distractions=distractions,
            longest_block_seconds=longest_block,
        )

        return {
            "date": date_iso,
            "total_seconds": total_sec,
            "pc_auto_seconds": pc_sec,
            "manual_seconds": man_sec,
            "active_input_seconds": active_in,
            "distractions": distractions,
            "longest_block_seconds": longest_block,
            "focus_score": focus_score,
            "goal_reached": total_sec >= goal_sec,
            "sources": sources,
            "topics": topics,
            "sessions": sessions[:25],
        }

    def get_summary(self, week_start: Optional[str] = None, now: Optional[datetime] = None) -> Dict[str, Any]:
        now = now or _now_omsk()
        today = now.date()
        today_iso = today.isoformat()

        with self.lock:
            state = self._load()

        goal_min = int(state.get("daily_goal_minutes") or DEFAULT_GOAL_MINUTES)
        goal_sec = goal_min * 60
        days_map = state.get("days") or {}

        raw_timer = state.get("active_timer")
        active_timer = None
        if isinstance(raw_timer, dict):
            elapsed = self._active_timer_elapsed(raw_timer, now)
            planned_min = raw_timer.get("planned_minutes")
            suspicious = elapsed >= 90 * 60 or (
                isinstance(planned_min, int) and elapsed >= (planned_min + 25) * 60
            )
            active_timer = {
                "started_at": raw_timer.get("started_at"),
                "topic": raw_timer.get("topic") or "Python",
                "paused": bool(raw_timer.get("paused")),
                "accumulated_seconds": max(0, int(raw_timer.get("accumulated_seconds") or 0)),
                "elapsed_seconds": elapsed,
                "planned_minutes": planned_min if isinstance(planned_min, int) else None,
                "suspicious_long": suspicious,
            }

        monday = _week_start_iso(week_start, today)
        sunday = monday + timedelta(days=6)
        week_days: List[Dict[str, Any]] = []
        week_total = 0
        week_active_days = 0
        week_longest_block = 0
        week_distractions = 0
        week_focus_weighted_num = 0.0
        week_focus_weighted_den = 0.0
        week_topics_agg: Dict[str, int] = {}

        for offset in range(7):
            d_iso = (monday + timedelta(days=offset)).isoformat()
            formatted = self._format_day(d_iso, days_map.get(d_iso), goal_sec)
            week_days.append(formatted)
            week_total += formatted["total_seconds"]
            if formatted["total_seconds"] > 0:
                week_active_days += 1
            if formatted["longest_block_seconds"] > week_longest_block:
                week_longest_block = formatted["longest_block_seconds"]
            week_distractions += formatted["distractions"]
            if formatted["focus_score"] is not None and formatted["pc_auto_seconds"] > 0:
                week_focus_weighted_num += formatted["focus_score"] * formatted["pc_auto_seconds"]
                week_focus_weighted_den += formatted["pc_auto_seconds"]
            for t in formatted["topics"]:
                week_topics_agg[t["label"]] = week_topics_agg.get(t["label"], 0) + t["seconds"]

        week_focus = (
            int(round(week_focus_weighted_num / week_focus_weighted_den))
            if week_focus_weighted_den > 0
            else None
        )
        week_top_topics = sorted(
            [{"label": k, "seconds": v} for k, v in week_topics_agg.items() if v > 0],
            key=lambda x: -x["seconds"],
        )[:6]

        today_summary = self._format_day(today_iso, days_map.get(today_iso), goal_sec)

        all_time_seconds = sum(self._day_total_seconds(v) for v in days_map.values())
        all_time_days = sum(1 for v in days_map.values() if self._day_total_seconds(v) > 0)
        cur_streak, best_streak = self._compute_streaks(state, today)
        level_info = _compute_level(all_time_seconds)

        # Multi-device PC live status: prefer any currently active device so an idle desktop
        # never overrides an actively coding laptop (and vice versa).
        candidates: List[Dict[str, Any]] = []
        raw_devices = state.get("pc_devices")
        if isinstance(raw_devices, dict):
            for dev_name, entry in raw_devices.items():
                if isinstance(entry, dict):
                    item = dict(entry)
                    item.setdefault("device", dev_name)
                    candidates.append(item)
        hb_legacy = state.get("last_pc_heartbeat")
        if isinstance(hb_legacy, dict) and not candidates:
            candidates.append(dict(hb_legacy))

        chosen_active: Optional[tuple[float, Dict[str, Any]]] = None
        chosen_afk: Optional[tuple[float, Dict[str, Any]]] = None
        chosen_latest: Optional[tuple[float, Dict[str, Any]]] = None
        for entry in candidates:
            hb_dt = _parse_iso_dt(entry.get("at"))
            if hb_dt is None:
                continue
            age = (now - hb_dt).total_seconds()
            if age < -60:
                continue
            if chosen_latest is None or age < chosen_latest[0]:
                chosen_latest = (age, entry)
            if 0 <= age <= PC_ACTIVE_WINDOW_SECONDS and entry.get("tracking"):
                if chosen_active is None or age < chosen_active[0]:
                    chosen_active = (age, entry)
            elif 0 <= age <= PC_AFK_DISPLAY_WINDOW_SECONDS and entry.get("idle"):
                if chosen_afk is None or age < chosen_afk[0]:
                    chosen_afk = (age, entry)

        pc_status = {
            "active_now": False,
            "idle": False,
            "device": None,
            "app": None,
            "topic": None,
            "title": None,
            "mode": None,
            "at": None,
        }
        if chosen_active is not None:
            e = chosen_active[1]
            dev = e.get("device")
            app_val = e.get("app")
            display_app = f"{dev} · {app_val}" if (dev and app_val and dev not in str(app_val)) else app_val
            pc_status = {
                "active_now": True,
                "idle": False,
                "device": dev,
                "app": display_app,
                "topic": e.get("topic"),
                "title": e.get("title"),
                "mode": e.get("mode"),
                "at": e.get("at"),
            }
        elif chosen_afk is not None:
            e = chosen_afk[1]
            pc_status = {
                "active_now": False,
                "idle": True,
                "device": e.get("device"),
                "app": e.get("app"),
                "topic": e.get("topic"),
                "title": e.get("title"),
                "mode": e.get("mode"),
                "at": e.get("at"),
            }
        elif chosen_latest is not None:
            e = chosen_latest[1]
            pc_status = {
                "active_now": False,
                "idle": False,
                "device": e.get("device"),
                "app": e.get("app"),
                "topic": e.get("topic"),
                "title": e.get("title"),
                "mode": e.get("mode"),
                "at": e.get("at"),
            }

        return {
            "as_of": now.isoformat(),
            "daily_goal_minutes": goal_min,
            "active_timer": active_timer,
            "today": today_summary,
            "week": {
                "period_start": monday.isoformat(),
                "period_end": sunday.isoformat(),
                "total_seconds": week_total,
                "active_days": week_active_days,
                "daily_average_seconds": round(week_total / week_active_days) if week_active_days > 0 else 0,
                "focus_score": week_focus,
                "longest_block_seconds": week_longest_block,
                "total_distractions": week_distractions,
                "top_topics": week_top_topics,
                "days": week_days,
            },
            "all_time": {
                "total_seconds": all_time_seconds,
                "total_days": all_time_days,
                "current_streak": cur_streak,
                "best_streak": best_streak,
                "level": level_info,
            },
            "pc_status": pc_status,
        }

    def start_timer(self, topic: str = "Python", planned_minutes: Optional[int] = None) -> Dict[str, Any]:
        now = _now_omsk()
        clean_topic = " ".join(str(topic or "Python").split()).strip()[:120] or "Python"
        clean_plan = int(planned_minutes) if isinstance(planned_minutes, int) and 5 <= planned_minutes <= 180 else None
        with self.lock:
            state = self._load()
            cur = state.get("active_timer")
            if isinstance(cur, dict):
                if cur.get("paused"):
                    cur["paused"] = False
                    cur["started_at"] = now.isoformat()
                    if topic and topic.strip():
                        cur["topic"] = clean_topic
                    if clean_plan is not None:
                        cur["planned_minutes"] = clean_plan
                    self._save(state)
            else:
                state["active_timer"] = {
                    "started_at": now.isoformat(),
                    "topic": clean_topic,
                    "accumulated_seconds": 0,
                    "paused": False,
                    "planned_minutes": clean_plan,
                }
                self._save(state)
        return self.get_summary(now=now)

    def pause_timer(self) -> Dict[str, Any]:
        now = _now_omsk()
        with self.lock:
            state = self._load()
            cur = state.get("active_timer")
            if isinstance(cur, dict) and not cur.get("paused"):
                cur["accumulated_seconds"] = self._active_timer_elapsed(cur, now)
                cur["paused"] = True
                cur["started_at"] = None
                self._save(state)
        return self.get_summary(now=now)

    def stop_timer(self, topic: Optional[str] = None, override_minutes: Optional[float] = None) -> Dict[str, Any]:
        now = _now_omsk()
        today_iso = _today_iso(now)
        with self.lock:
            state = self._load()
            cur = state.get("active_timer")
            if isinstance(cur, dict):
                if override_minutes is not None and override_minutes > 0:
                    elapsed = min(MAX_MANUAL_TIMER_SECONDS, int(round(float(override_minutes) * 60)))
                else:
                    elapsed = self._active_timer_elapsed(cur, now)
                final_topic = " ".join(str(topic or cur.get("topic") or "Python").split()).strip()[:120] or "Python"
                state["active_timer"] = None
                if elapsed >= MIN_SAVE_SESSION_SECONDS:
                    day = self._get_day(state, today_iso)
                    day["manual_seconds"] = int(day.get("manual_seconds") or 0) + elapsed
                    if elapsed > int(day.get("longest_block_seconds") or 0):
                        day["longest_block_seconds"] = elapsed
                    if final_topic.lower() != "python":
                        topics = day.setdefault("topics", {})
                        topics[final_topic] = int(topics.get(final_topic) or 0) + elapsed
                    started_dt = now - timedelta(seconds=elapsed)
                    day["sessions"].append(
                        {
                            "id": str(uuid4())[:12],
                            "started_at": started_dt.isoformat(),
                            "ended_at": now.isoformat(),
                            "seconds": elapsed,
                            "source": "timer",
                            "topic": final_topic,
                        }
                    )
                self._save(state)
                self._sync_coding_habit_if_goal_met(state, today_iso)
        return self.get_summary(now=now)

    def discard_timer(self) -> Dict[str, Any]:
        now = _now_omsk()
        with self.lock:
            state = self._load()
            if state.get("active_timer") is not None:
                state["active_timer"] = None
                self._save(state)
        return self.get_summary(now=now)

    def log_manual(self, minutes: float, *, target_date: Optional[str] = None, topic: str = "Python") -> Dict[str, Any]:
        now = _now_omsk()
        seconds = int(round(float(minutes) * 60))
        if seconds < 10 or seconds > 12 * 3600:
            raise HTTPException(422, "Укажи длительность от 1 до 720 минут.")

        date_iso = _today_iso(now)
        if target_date:
            try:
                date_iso = date.fromisoformat(target_date.strip()[:10]).isoformat()
            except ValueError:
                raise HTTPException(422, "Неверный формат даты (нужен YYYY-MM-DD).") from None

        clean_topic = " ".join(str(topic or "Python").split()).strip()[:120] or "Python"
        with self.lock:
            state = self._load()
            day = self._get_day(state, date_iso)
            day["manual_seconds"] = int(day.get("manual_seconds") or 0) + seconds
            if clean_topic.lower() != "python":
                topics = day.setdefault("topics", {})
                topics[clean_topic] = int(topics.get(clean_topic) or 0) + seconds
            started_dt = now - timedelta(seconds=seconds)
            day["sessions"].append(
                {
                    "id": str(uuid4())[:12],
                    "started_at": started_dt.isoformat(),
                    "ended_at": now.isoformat(),
                    "seconds": seconds,
                    "source": "manual",
                    "topic": clean_topic,
                }
            )
            self._save(state)
            self._sync_coding_habit_if_goal_met(state, date_iso)
        return self.get_summary(now=now)

    def delete_session(self, session_id: str) -> Dict[str, Any]:
        now = _now_omsk()
        sid = str(session_id or "").strip()
        if not sid:
            raise HTTPException(400, "Укажи ID сессии.")
        with self.lock:
            state = self._load()
            found = False
            for _, day_obj in (state.get("days") or {}).items():
                if not isinstance(day_obj, dict):
                    continue
                sessions = day_obj.get("sessions") or []
                for idx, sess in enumerate(sessions):
                    if str(sess.get("id")) == sid:
                        sec = max(0, int(sess.get("seconds") or 0))
                        sessions.pop(idx)
                        day_obj["manual_seconds"] = max(0, int(day_obj.get("manual_seconds") or 0) - sec)
                        found = True
                        break
                if found:
                    break
            if not found:
                raise HTTPException(404, "Сессия не найдена.")
            self._save(state)
        return self.get_summary(now=now)

    def set_goal(self, daily_goal_minutes: int) -> Dict[str, Any]:
        now = _now_omsk()
        with self.lock:
            state = self._load()
            state["daily_goal_minutes"] = int(daily_goal_minutes)
            self._save(state)
            self._sync_coding_habit_if_goal_met(state, _today_iso(now))
        return self.get_summary(now=now)

    def record_pc_heartbeat(self, payload: PcHeartbeatInput) -> Dict[str, Any]:
        now = _now_omsk()
        date_iso = _today_iso(now)
        if payload.date:
            try:
                date_iso = date.fromisoformat(payload.date.strip()[:10]).isoformat()
            except ValueError:
                pass

        with self.lock:
            state = self._load()
            app_label = " ".join(str(payload.app or "PC").split()).strip()[:80] or "PC"
            device_clean = " ".join(str(payload.device or "").split()).strip()[:60] or "ПК"
            topic_clean = " ".join(str(payload.topic or "").split()).strip()[:80]
            title_clean = " ".join(str(payload.title or "").split()).strip()[:200]
            mode_clean = "video" if str(payload.mode or "").lower() == "video" else "coding"

            hb_record = {
                "at": now.isoformat(),
                "device": device_clean,
                "app": app_label,
                "topic": topic_clean or None,
                "title": title_clean,
                "tracking": bool(payload.tracking),
                "idle": bool(payload.idle),
                "mode": mode_clean,
            }
            state["last_pc_heartbeat"] = hb_record
            devices = state.setdefault("pc_devices", {})
            if not isinstance(devices, dict):
                devices = {}
                state["pc_devices"] = devices
            devices[device_clean] = hb_record
            if len(devices) > 8:
                keep_devs = sorted(devices.items(), key=lambda kv: str((kv[1] or {}).get("at") or ""))[-8:]
                state["pc_devices"] = dict(keep_devs)

            hb_id = (payload.heartbeat_id or "").strip()
            seen = state.setdefault("seen_heartbeats", [])
            duplicate = bool(hb_id and hb_id in seen)

            # Avoid double-counting when manual timer is running!
            active_timer = state.get("active_timer")
            manual_timer_running = isinstance(active_timer, dict) and not active_timer.get("paused")

            added_seconds = 0
            if not duplicate and not manual_timer_running and (payload.delta_seconds > 0 or payload.distractions > 0):
                day = self._get_day(state, date_iso)
                delta = min(MAX_HEARTBEAT_DELTA_SECONDS, max(0, int(payload.delta_seconds)))
                if delta > 0:
                    day["pc_auto_seconds"] = int(day.get("pc_auto_seconds") or 0) + delta
                    active_in = min(delta, max(0, int(payload.active_input_seconds or 0)))
                    day["active_input_seconds"] = int(day.get("active_input_seconds") or 0) + active_in
                    if mode_clean == "video":
                        day["video_seconds"] = int(day.get("video_seconds") or 0) + delta
                    sources = day.setdefault("sources", {})
                    sources[app_label] = int(sources.get(app_label) or 0) + delta
                    if topic_clean:
                        topics = day.setdefault("topics", {})
                        topics[topic_clean] = int(topics.get(topic_clean) or 0) + delta
                    added_seconds = delta
                if payload.distractions > 0:
                    day["distractions"] = int(day.get("distractions") or 0) + int(payload.distractions)
                if payload.deep_block_seconds > int(day.get("longest_block_seconds") or 0):
                    day["longest_block_seconds"] = int(payload.deep_block_seconds)
                if hb_id:
                    seen.append(hb_id)

            self._save(state)
            habit_marked = self._sync_coding_habit_if_goal_met(state, date_iso) if added_seconds > 0 else False

        day_summary = self._format_day(
            date_iso,
            state.get("days", {}).get(date_iso),
            int(state.get("daily_goal_minutes") or DEFAULT_GOAL_MINUTES) * 60,
        )
        return {
            "ok": True,
            "added_seconds": added_seconds,
            "skipped_manual_timer": manual_timer_running,
            "habit_marked": habit_marked,
            "today_total_seconds": day_summary["total_seconds"],
            "focus_score": day_summary["focus_score"],
            "daily_goal_minutes": int(state.get("daily_goal_minutes") or DEFAULT_GOAL_MINUTES),
        }

    def get_ai_summary(self) -> str:
        """Compact summary for AI Coach system prompt."""
        try:
            s = self.get_summary()
            today_min = round(s["today"]["total_seconds"] / 60)
            week_min = round(s["week"]["total_seconds"] / 60)
            all_hrs = round(s["all_time"]["total_seconds"] / 3600, 1)
            streak = s["all_time"]["current_streak"]
            goal = s["daily_goal_minutes"]
            lvl = s["all_time"]["level"]
            focus_part = (
                f", фокус {s['today']['focus_score']}%"
                if s["today"].get("focus_score") is not None
                else ""
            )
            topics = [t["label"] for t in (s["today"].get("topics") or [])[:3]]
            topics_part = f", темы сегодня: {', '.join(topics)}" if topics else ""
            return (
                f"Учёба Python (FitPulse · Lvl {lvl['level']} «{lvl['title']}»): "
                f"сегодня {today_min} мин{focus_part} (цель {goal} мин){topics_part}; "
                f"за неделю {week_min // 60} ч {week_min % 60} мин ({s['week']['active_days']} дн.), "
                f"всего {all_hrs} ч, стрик {streak} дн."
            )
        except Exception:
            return ""


study_store = StudyTracker()
router = APIRouter(prefix="/api/study", tags=["study"])


@router.get("")
def get_study_summary(week_start: Optional[str] = Query(default=None, max_length=16)):
    return study_store.get_summary(week_start=week_start)


@router.post("/timer/start")
def start_study_timer(body: Optional[TimerStartInput] = None):
    return study_store.start_timer(
        topic=(body.topic if body else "Python"),
        planned_minutes=(body.planned_minutes if body else None),
    )


@router.post("/timer/pause")
def pause_study_timer():
    return study_store.pause_timer()


@router.post("/timer/stop")
def stop_study_timer(body: Optional[TimerStopInput] = None):
    return study_store.stop_timer(
        topic=(body.topic if body else None),
        override_minutes=(body.override_minutes if body else None),
    )


@router.post("/timer/discard")
def discard_study_timer():
    return study_store.discard_timer()


@router.post("/log")
def log_manual_study(body: ManualLogInput):
    return study_store.log_manual(body.minutes, target_date=body.date, topic=body.topic)


@router.delete("/sessions/{session_id}")
def delete_study_session(session_id: str):
    return study_store.delete_session(session_id)


@router.put("/goal")
def update_study_goal(body: GoalInput):
    return study_store.set_goal(body.daily_goal_minutes)


@router.post("/pc-heartbeat")
def pc_study_heartbeat(body: PcHeartbeatInput):
    return study_store.record_pc_heartbeat(body)
