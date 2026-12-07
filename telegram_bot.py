"""Telegram bot for FitPulse notifications, weekly report images, reading updates, and AI coach chat."""
import hashlib
import hmac
import io
import json
import os
import re
import threading
import time
from datetime import datetime, timezone, timedelta
from typing import Any, Dict, List, Optional, Tuple

import telebot
from telebot import types

from config import DATA_DIR

TZ = timezone(timedelta(hours=6))
SUBSCRIBERS_KEY = "fitpulse_telegram_subscribers"
SUBSCRIBERS_FILE = DATA_DIR / "telegram_subscribers.json"
READING_PROMPT_KEY = "fitpulse_tg_reading_prompt"
READING_PROMPT_FILE = DATA_DIR / "tg_reading_prompt.json"

_bot_lock = threading.Lock()
_bot_instance: Optional[telebot.TeleBot] = None
_polling_started = False


def get_telegram_token() -> str:
    return (os.getenv("TELEGRAM_BOT_TOKEN") or os.getenv("TELEGRAM_TOKEN") or "").strip()


def get_allowed_chat_id() -> Optional[int]:
    raw = (os.getenv("TELEGRAM_USER_CHAT_ID") or os.getenv("TELEGRAM_CHAT_ID") or "").strip()
    if not raw:
        return None
    try:
        return int(raw)
    except ValueError:
        return None


def get_webhook_secret() -> str:
    custom = os.getenv("TELEGRAM_WEBHOOK_SECRET", "").strip()
    if custom:
        return custom
    token = get_telegram_token()
    return hashlib.sha256(f"fitpulse-tg-webhook\0{token}".encode("utf-8")).hexdigest()[:48]


def is_telegram_configured() -> bool:
    return bool(get_telegram_token())


def _read_json_store(cloud_key: str, file_path, default: Any) -> Any:
    try:
        from cloud_storage import get_cloud_data, is_cloud_configured
        if is_cloud_configured():
            data = get_cloud_data(cloud_key)
            if data is not None:
                return data
    except Exception as error:
        print(f"[Telegram] Cloud read note ({cloud_key}): {error}")
    try:
        if file_path.exists():
            return json.loads(file_path.read_text(encoding="utf-8"))
    except Exception:
        pass
    return default


def _write_json_store(cloud_key: str, file_path, value: Any) -> None:
    try:
        from cloud_storage import set_cloud_data, is_cloud_configured
        if is_cloud_configured():
            set_cloud_data(cloud_key, value)
    except Exception as error:
        print(f"[Telegram] Cloud write note ({cloud_key}): {error}")
    try:
        file_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = file_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
        tmp.replace(file_path)
    except Exception:
        pass


def get_all_subscribers() -> List[int]:
    owner_id = get_allowed_chat_id()
    raw = _read_json_store(SUBSCRIBERS_KEY, SUBSCRIBERS_FILE, [])
    subs: List[int] = []
    if isinstance(raw, list):
        for item in raw:
            try:
                cid = int(item)
                if cid not in subs:
                    subs.append(cid)
            except (TypeError, ValueError):
                continue
    if owner_id is not None:
        return [owner_id]
    return subs


def register_subscriber(chat_id: int) -> bool:
    owner_id = get_allowed_chat_id()
    if owner_id is not None and chat_id != owner_id:
        return False
    subs = get_all_subscribers()
    if chat_id not in subs:
        subs.append(chat_id)
        _write_json_store(SUBSCRIBERS_KEY, SUBSCRIBERS_FILE, subs)
    return True


def is_authorized_chat(chat_id: int) -> bool:
    owner_id = get_allowed_chat_id()
    if owner_id is not None:
        return chat_id == owner_id
    return True


def _mark_reading_prompt(chat_id: Optional[int] = None) -> None:
    data = _read_json_store(READING_PROMPT_KEY, READING_PROMPT_FILE, {})
    if not isinstance(data, dict):
        data = {}
    key = str(chat_id) if chat_id is not None else "global"
    data[key] = time.time()
    _write_json_store(READING_PROMPT_KEY, READING_PROMPT_FILE, data)


def _has_recent_reading_prompt(chat_id: int, max_age_seconds: int = 12 * 3600) -> bool:
    data = _read_json_store(READING_PROMPT_KEY, READING_PROMPT_FILE, {})
    if not isinstance(data, dict):
        return False
    now = time.time()
    for key in (str(chat_id), "global"):
        ts = data.get(key)
        if isinstance(ts, (int, float)) and 0 <= (now - ts) <= max_age_seconds:
            return True
    return False


def _clear_reading_prompt(chat_id: int) -> None:
    data = _read_json_store(READING_PROMPT_KEY, READING_PROMPT_FILE, {})
    if isinstance(data, dict):
        data.pop(str(chat_id), None)
        data.pop("global", None)
        _write_json_store(READING_PROMPT_KEY, READING_PROMPT_FILE, data)


def _is_reading_text(text: str) -> bool:
    lowered = (text or "").lower()
    return any(word in lowered for word in ("страниц", "книг", "читал", "чтени", "прочита"))


def split_message(text: str, max_len: int = 3900) -> List[str]:
    if not text:
        return [""]
    if len(text) <= max_len:
        return [text]
    chunks: List[str] = []
    remaining = text
    while len(remaining) > max_len:
        split_at = remaining.rfind("\n\n", 0, max_len)
        if split_at == -1:
            split_at = remaining.rfind("\n", 0, max_len)
        if split_at == -1:
            split_at = remaining.rfind(" ", 0, max_len)
        if split_at <= 0:
            split_at = max_len
        chunks.append(remaining[:split_at].rstrip())
        remaining = remaining[split_at:].lstrip()
    if remaining:
        chunks.append(remaining)
    return chunks


def get_main_keyboard() -> types.ReplyKeyboardMarkup:
    kb = types.ReplyKeyboardMarkup(resize_keyboard=True)
    kb.row("📊 Недельный отчёт", "📅 Сегодня")
    kb.row("📚 Книга", "🧹 Очистить чат")
    return kb


def _send_text_safe(bot: telebot.TeleBot, chat_id: int, text: str, reply_markup=None) -> None:
    for index, chunk in enumerate(split_message(text)):
        markup = reply_markup if index == 0 else None
        try:
            bot.send_message(chat_id, chunk, parse_mode="Markdown", reply_markup=markup)
        except Exception:
            bot.send_message(chat_id, chunk, reply_markup=markup)


def send_notification(title: str, body: str, *, tag: str = "") -> int:
    """Sends a notification message to all registered Telegram subscribers."""
    if not is_telegram_configured():
        return 0
    subs = get_all_subscribers()
    if not subs:
        return 0
    bot = get_bot()
    if bot is None:
        return 0
    text = f"*{title}*\n{body}".strip() if title and body and title.strip() != body.strip() else (body or title)
    if _is_reading_text(text):
        _mark_reading_prompt()
    sent = 0
    for cid in subs:
        try:
            _send_text_safe(bot, cid, text)
            sent += 1
        except Exception as error:
            print(f"[Telegram] Notification send error ({cid}): {error}")
    return sent


def send_photo_notification(image_bytes: bytes, *, caption: str = "", target_chat_id: Optional[int] = None) -> int:
    """Sends a PNG image to target chat or all subscribers."""
    if not is_telegram_configured():
        return 0
    bot = get_bot()
    if bot is None:
        return 0
    targets = [target_chat_id] if target_chat_id is not None else get_all_subscribers()
    if not targets:
        return 0
    sent = 0
    for cid in targets:
        try:
            bio = io.BytesIO(image_bytes)
            bio.name = "fitpulse-weekly.png"
            bot.send_photo(cid, bio, caption=caption[:1024] if caption else None)
            sent += 1
        except Exception as error:
            print(f"[Telegram] Photo send error ({cid}): {error}")
    return sent


def send_weekly_report_notification(target_chat_id: Optional[int] = None) -> int:
    """Renders the current weekly report infographic PNG and sends it to Telegram."""
    try:
        import weekly_reports
        import sleep_data
        from trainer_runtime import coach

        start = weekly_reports.week_start(None)
        sleep = None
        try:
            sleep = sleep_data.get_summary(start, start + timedelta(days=6))
        except Exception:
            sleep = None
        report = weekly_reports.summary(coach, start, include_weights=not bool(sleep and sleep.get("weights")))
        if sleep and sleep.get("weights"):
            report = weekly_reports.merge_weights(report, sleep["weights"])
        image_bytes = weekly_reports.render_image(report, sleep)
        avg = report.get("averages", {})
        delta = report.get("weight_change")
        delta_str = f"{delta:+.1f} кг" if delta is not None else "нет данных"
        caption = (
            f"📊 Недельный отчёт ({report['period_start']} — {report['period_end']})\n"
            f"🏋️ Тренировки: {report['workout_count']} · Тоннаж: {report['tonnage_kg']:,.0f} кг\n"
            f"🔥 Калории: {avg.get('calories') or '—'} ккал/день · Белок: {avg.get('protein') or '—'} г/день\n"
            f"⚖️ Вес за неделю: {delta_str}"
        )
        return send_photo_notification(image_bytes, caption=caption, target_chat_id=target_chat_id)
    except Exception as error:
        print(f"[Telegram] Weekly report error: {error}")
        return 0


def parse_reading_update(text: str, *, allow_bare_number: bool = False) -> Optional[Tuple[str, int]]:
    """Extracts ('set', page) or ('add', delta_pages) from natural Russian/English messages."""
    cleaned = (text or "").strip()
    if not cleaned:
        return None

    add_patterns = [
        r"^\+\s*(\d{1,4})(?:\s*(?:стр\.?|страниц[ыау]?|pages?|p\.?))?$",
        r"^(?:прочитал|прочел|прочёл|добавь|прибавь|плюс)\s+(\d{1,4})\s*(?:стр\.?|страниц[ыау]?|pages?)?$",
        r"^(\d{1,4})\s*(?:стр\.?|страниц[ыау]?)\s+(?:прочитал|прочел|прочёл)$",
    ]
    for pattern in add_patterns:
        match = re.match(pattern, cleaned, flags=re.IGNORECASE)
        if match:
            val = int(match.group(1))
            if 1 <= val <= 2000:
                return ("add", val)

    set_patterns = [
        r"^/page\s+(\d{1,5})$",
        r"^(?:я\s+)?(?:сейчас\s+)?(?:на\s+)?(\d{1,5})\s*(?:-\s*й|й)?\s*(?:стр\.?|страниц[еуа]?|page)\b.*$",
        r"^(?:стр\.?|страница|page|дочитал\s+до|дошел\s+до|дошёл\s+до|остановился\s+на|на\s+странице|на\s+стр\.?)\s*[:№#]?\s*(\d{1,5})\b.*$",
        r"^прочитал\s+до\s+(\d{1,5})(?:\s*(?:стр\.?|страниц[ые]?))?$",
    ]
    for pattern in set_patterns:
        match = re.match(pattern, cleaned, flags=re.IGNORECASE)
        if match:
            val = int(match.group(1))
            if 0 <= val <= 20000:
                return ("set", val)

    if allow_bare_number:
        bare = re.match(r"^(\d{1,5})$", cleaned)
        if bare:
            val = int(bare.group(1))
            if 1 <= val <= 20000:
                return ("set", val)

    return None


def apply_reading_update(mode: str, value: int, *, chat_id: Optional[int] = None) -> str:
    """Updates the currently active reading book in BooksManager and syncs reading habit."""
    from books_manager import BooksManager

    bm = BooksManager()
    books = bm.get_books()
    current = next((b for b in books if b.get("status") == "reading"), None)
    if not current:
        return "📚 Сейчас нет активной книги со статусом «Читаю». Добавь или выбери книгу в приложении."

    old_page = int(current.get("current_page") or 0)
    total = max(1, int(current.get("total_pages") or 300))
    if mode == "add":
        updated = bm.record_reading_session(current["id"], value)
    else:
        updated = bm.update_book(current["id"], current_page=value)

    if chat_id is not None:
        _clear_reading_prompt(chat_id)

    new_page = int(updated.get("current_page") or 0)
    pct = min(100, round((new_page / total) * 100))
    delta = new_page - old_page
    habit_note = ""
    if delta >= 10 or (mode == "add" and value >= 10):
        habit_note = "\n✅ Привычка чтения (10+ стр.) на сегодня отмечена."
    elif delta > 0:
        habit_note = f"\n📖 +{delta} стр. за сегодня (для привычки нужно 10+ стр.)."

    if updated.get("status") == "finished":
        return f"🎉 Книга «{updated['title']}» дочитана ({new_page}/{total} стр., 100%)!{habit_note}"
    return f"📚 «{updated['title']}»: страница {new_page} из {total} ({pct}%).{habit_note}"


def _build_today_summary() -> str:
    from trainer_runtime import coach
    from habits_manager import HabitsManager
    from books_manager import BooksManager

    now = datetime.now(TZ)
    today_str = now.strftime("%Y-%m-%d")
    lines = [f"📅 *Итоги на {now.strftime('%d.%m.%Y')}*"]

    try:
        if coach.yazio.is_configured():
            summary = coach.yazio.get_daily_summary(today_str) or {}
            cal = round(summary.get("energy") or 0)
            p = round(summary.get("protein") or 0)
            f = round(summary.get("fat") or 0)
            c = round(summary.get("carb") or 0)
            lines.append(f"🍽 Питание: {cal} ккал (Б {p}г / Ж {f}г / У {c}г)")
    except Exception:
        pass

    try:
        hm = HabitsManager()
        habits = hm.get_habits()
        done = sum(1 for h in habits if h.get("history", {}).get(today_str))
        lines.append(f"✅ Привычки: {done} из {len(habits)}")
    except Exception:
        pass

    try:
        bm = BooksManager()
        cur = next((b for b in bm.get_books() if b.get("status") == "reading"), None)
        if cur:
            lines.append(f"📚 Книга: «{cur['title']}» — {cur.get('current_page', 0)}/{cur.get('total_pages', 0)} стр.")
    except Exception:
        pass

    try:
        last_w = coach.analyzer.get_latest_workout() if coach.analyzer else None
        if last_w:
            lines.append(f"🏋️ Последняя тренировка: {last_w.get('title')} ({str(last_w.get('start_time', ''))[:10]})")
    except Exception:
        pass

    return "\n".join(lines)


def _format_book_status() -> str:
    from books_manager import BooksManager
    bm = BooksManager()
    cur = next((b for b in bm.get_books() if b.get("status") == "reading"), None)
    if not cur:
        return "📚 Сейчас нет книги со статусом «Читаю»."
    page = cur.get("current_page", 0)
    total = max(1, cur.get("total_pages", 300))
    pct = min(100, round((page / total) * 100))
    return (
        f"📚 *Сейчас читаешь:* «{cur['title']}»\n"
        f"Прогресс: {page} из {total} стр. ({pct}%)\n\n"
        f"Чтобы обновить, просто напиши в чат: `стр 180` или `+15 стр`."
    )


def _handle_ai_message(chat_id: int, user_msg: str) -> str:
    from trainer_runtime import (
        coach,
        ask_gemini_ai,
        analyze_post_workout_feedback,
        load_pending_checkin,
        save_pending_checkin,
    )
    from daily_review import is_workout_checkin, recent_checkin, collect_daily_review
    from habits_manager import HabitsManager
    from books_manager import BooksManager
    from chat_store import read_history, save_history
    import sleep_data

    habits_mgr = HabitsManager()
    books_mgr = BooksManager()
    try:
        habits_mgr.sync_with_hevy_and_yazio(coach)
    except Exception:
        pass

    pending = None
    workout_feedback = is_workout_checkin(user_msg)
    try:
        pending = load_pending_checkin()
        workout_feedback = is_workout_checkin(user_msg, pending)
        if workout_feedback and recent_checkin(pending) and not pending.get("responded"):
            pending["responded"] = True
            pending["last_user_feedback"] = user_msg
            pending["last_feedback_time"] = time.time()
            save_pending_checkin(pending)
    except Exception:
        pass

    sleep_context = ""
    try:
        today = datetime.now(TZ).date()
        sleep_summary = sleep_data.get_summary(today - timedelta(days=6), today)
        sleep_context = sleep_data.ai_context(sleep_summary)
    except Exception:
        pass

    history_payload: List[Dict[str, str]] = []
    try:
        stored = read_history()
        for item in stored[-8:]:
            role = "user" if item.get("sender") == "user" else "model"
            text = (item.get("text") or "").strip()
            if text:
                history_payload.append({"role": role, "text": text})
    except Exception:
        pass

    if workout_feedback:
        daily_context, reading_progress = collect_daily_review(coach, habits_mgr, books_mgr)
        reply = analyze_post_workout_feedback(
            user_msg,
            pending.get("workout_id") if recent_checkin(pending) else None,
            daily_context=daily_context,
            reading_progress=reading_progress,
            extra_context=sleep_context,
        )
    else:
        reply = ask_gemini_ai(user_msg, force_llm=True, history=history_payload, extra_context=sleep_context)

    try:
        now = datetime.now(TZ)
        ts_label = now.strftime("%d.%m · %H:%M")
        base_id = f"tg-{int(time.time() * 1000)}"
        save_history([
            {"id": base_id + "-u", "sender": "user", "text": user_msg, "timestamp": ts_label, "created_at": now.isoformat()},
            {"id": base_id + "-c", "sender": "coach", "text": reply, "timestamp": ts_label, "created_at": now.isoformat()},
        ])
    except Exception as error:
        print(f"[Telegram] History save note: {error}")

    return reply


def _register_handlers(bot: telebot.TeleBot) -> None:
    @bot.message_handler(commands=["start", "help"])
    def handle_start(message):
        if not is_authorized_chat(message.chat.id):
            bot.send_message(message.chat.id, "⛔ Доступ ограничен владельцу.")
            return
        register_subscriber(message.chat.id)
        welcome = (
            "⚡ *FitPulse AI Coach* подключён!\n\n"
            "• Все уведомления (зал, стирка, вечерний отчёт, чек-ин после тренировки, кастомные напоминания) теперь приходят сюда.\n"
            "• По воскресеньям (и по кнопке «📊 Недельный отчёт») — готовая карточка-картинка недели.\n"
            "• Чтобы отметить прочитанные страницы, просто напиши `стр 180` или `+15 стр` (или ответь числом на напоминание).\n"
            "• Любое обычное сообщение — прямой чат с ИИ-тренером."
        )
        _send_text_safe(bot, message.chat.id, welcome, reply_markup=get_main_keyboard())

    @bot.message_handler(commands=["week"])
    def handle_week(message):
        if not is_authorized_chat(message.chat.id):
            return
        register_subscriber(message.chat.id)
        bot.send_chat_action(message.chat.id, "upload_photo")
        count = send_weekly_report_notification(target_chat_id=message.chat.id)
        if not count:
            bot.send_message(message.chat.id, "⚠️ Не удалось сформировать недельный отчёт.")

    @bot.message_handler(commands=["today"])
    def handle_today(message):
        if not is_authorized_chat(message.chat.id):
            return
        register_subscriber(message.chat.id)
        _send_text_safe(bot, message.chat.id, _build_today_summary(), reply_markup=get_main_keyboard())

    @bot.message_handler(commands=["book", "page"])
    def handle_book(message):
        if not is_authorized_chat(message.chat.id):
            return
        register_subscriber(message.chat.id)
        parsed = parse_reading_update(message.text or "")
        if parsed:
            mode, value = parsed
            reply = apply_reading_update(mode, value, chat_id=message.chat.id)
            _send_text_safe(bot, message.chat.id, reply, reply_markup=get_main_keyboard())
            return
        _mark_reading_prompt(message.chat.id)
        _send_text_safe(bot, message.chat.id, _format_book_status(), reply_markup=get_main_keyboard())

    @bot.message_handler(commands=["clear"])
    def handle_clear(message):
        if not is_authorized_chat(message.chat.id):
            return
        from chat_store import save_history
        try:
            save_history([], clear=True)
            bot.send_message(message.chat.id, "🧹 История диалога с тренером очищена.", reply_markup=get_main_keyboard())
        except Exception as error:
            bot.send_message(message.chat.id, f"⚠️ Не удалось очистить историю: {error}")

    @bot.message_handler(content_types=["text"])
    def handle_text(message):
        if not is_authorized_chat(message.chat.id):
            bot.send_message(message.chat.id, "⛔ Доступ ограничен владельцу.")
            return
        register_subscriber(message.chat.id)
        text = (message.text or "").strip()
        if not text:
            return

        if text == "📊 Недельный отчёт":
            handle_week(message)
            return
        if text == "📅 Сегодня":
            handle_today(message)
            return
        if text == "📚 Книга":
            handle_book(message)
            return
        if text == "🧹 Очистить чат":
            handle_clear(message)
            return

        replied_text = getattr(getattr(message, "reply_to_message", None), "text", "") or ""
        allow_bare = _is_reading_text(replied_text) or _has_recent_reading_prompt(message.chat.id)
        reading_update = parse_reading_update(text, allow_bare_number=allow_bare)
        if reading_update:
            mode, value = reading_update
            reply = apply_reading_update(mode, value, chat_id=message.chat.id)
            _send_text_safe(bot, message.chat.id, reply, reply_markup=get_main_keyboard())
            return

        bot.send_chat_action(message.chat.id, "typing")
        reply = _handle_ai_message(message.chat.id, text)
        _send_text_safe(bot, message.chat.id, reply, reply_markup=get_main_keyboard())


def get_bot() -> Optional[telebot.TeleBot]:
    global _bot_instance
    token = get_telegram_token()
    if not token:
        return None
    with _bot_lock:
        if _bot_instance is None:
            bot = telebot.TeleBot(token, threaded=False)
            _register_handlers(bot)
            _bot_instance = bot
        return _bot_instance


def process_webhook_update(raw_body: bytes, secret_header: Optional[str]) -> bool:
    """Validates Telegram webhook secret and processes an incoming update."""
    if not is_telegram_configured():
        return False
    expected = get_webhook_secret()
    if not isinstance(secret_header, str) or not hmac.compare_digest(secret_header, expected):
        raise PermissionError("Invalid Telegram webhook secret")
    bot = get_bot()
    if bot is None:
        return False
    payload = raw_body.decode("utf-8")
    update = types.Update.de_json(payload)
    if update is not None:
        bot.process_new_updates([update])
    return True


def setup_telegram_transport() -> None:
    """Configures Telegram webhook on Render/public URL or starts polling when requested."""
    global _polling_started
    if not is_telegram_configured():
        return
    bot = get_bot()
    if bot is None:
        return
    base_url = (os.getenv("TELEGRAM_WEBHOOK_URL") or os.getenv("RENDER_EXTERNAL_URL") or "").strip().rstrip("/")
    if base_url:
        webhook_url = f"{base_url}/api/telegram/webhook"
        try:
            bot.set_webhook(url=webhook_url, secret_token=get_webhook_secret(), drop_pending_updates=False)
            print(f"[Telegram] Webhook configured: {webhook_url}")
        except Exception as error:
            print(f"[Telegram] Webhook setup note: {error}")
        return

    if os.getenv("TELEGRAM_POLLING", "0").strip().lower() in ("1", "true", "yes") and not _polling_started:
        _polling_started = True
        def _poll():
            try:
                bot.remove_webhook()
            except Exception:
                pass
            bot.infinity_polling(skip_pending=True, timeout=30, long_polling_timeout=25)
        threading.Thread(target=_poll, daemon=True, name="telegram-polling").start()
        print("[Telegram] Polling started")
