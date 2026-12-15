"""Web-only startup. Background work never waits before binding the HTTP port."""
import os
import threading
import time

_started = False
_task_lock = threading.Lock()
_sync_ready = threading.Event()

def authorize_scheduler(header):
    import hashlib, hmac
    secret = os.getenv('HEALTH_IMPORT_TOKEN', '')
    if len(secret) < 32 or not isinstance(header, str):
        return False
    expected = hashlib.sha256(('fitpulse-scheduler-v1\0' + secret).encode()).hexdigest()
    return hmac.compare_digest(header, 'Bearer ' + expected)



def _run_pending_tasks():
    from notification_settings import dispatch_scheduled_push
    from custom_reminders import dispatch_custom_pushes
    from push_test_queue import dispatch_test_pushes
    from trainer_runtime import check_for_new_workouts_and_sync, dispatch_checkin_if_due
    from evening_report import dispatch_pending_tests
    errors = []
    for task in (dispatch_pending_tests, dispatch_scheduled_push, dispatch_custom_pushes, dispatch_test_pushes, check_for_new_workouts_and_sync, dispatch_checkin_if_due):
        try:
            task()
        except Exception as error:
            print(f'[Scheduler] {task.__name__}: {type(error).__name__}')
            errors.append(task.__name__)
    if errors:
        raise RuntimeError('Scheduled tasks failed: ' + ', '.join(errors))


def run_pending_tasks(wait_for_sync: bool = False):
    if not _sync_ready.is_set():
        if wait_for_sync:
            _sync_ready.wait(timeout=45)
        if not _sync_ready.is_set():
            return 'busy'
    if not _task_lock.acquire(blocking=False):
        return 'busy'
    try:
        _run_pending_tasks()
        return 'ok'
    finally:
        _task_lock.release()


def start_background_services():
    global _started
    if _started:
        return
    _started = True
    def sync():
        from trainer_runtime import coach, check_for_new_workouts_and_sync
        try:
            coach.reload(auto_sync=True)
        except Exception as error:
            print(f'[Startup] Sync: {type(error).__name__}')
        finally:
            _sync_ready.set()
        try:
            from telegram_bot import setup_telegram_transport
            setup_telegram_transport()
        except Exception as error:
            print(f'[Telegram] Setup: {type(error).__name__}')
        last_habits_sync = 0
        last_shikimori_sync = 0.0
        last_anime_release_check = 0.0
        SHIKIMORI_INTERVAL_SECONDS = 4 * 3600
        ANIME_RELEASE_INTERVAL_SECONDS = 2 * 3600
        while True:
            try:
                check_for_new_workouts_and_sync()
            except Exception as error:
                print(f'[Hevy] Sync: {type(error).__name__}')
            if time.monotonic() - last_habits_sync >= 300:
                try:
                    from habits_manager import HabitsManager
                    HabitsManager().sync_with_hevy_and_yazio(coach)
                except Exception as error:
                    print(f'[Habits] Background sync: {type(error).__name__}')
                last_habits_sync = time.monotonic()
            if last_shikimori_sync == 0.0 or time.monotonic() - last_shikimori_sync >= SHIKIMORI_INTERVAL_SECONDS:
                try:
                    from shikimori_client import get_user_anime_rates
                    from media_library import library as media_store
                    nick, entries = get_user_anime_rates()
                    if entries:
                        res = media_store.sync_shikimori(nick, entries)
                        info = res.get('shikimori_sync', {})
                        print(f"[Shikimori] Auto-sync ({nick}): +{info.get('added', 0)} / ~{info.get('updated', 0)}")
                except Exception as error:
                    print(f'[Shikimori] Auto-sync note: {type(error).__name__}')
                last_shikimori_sync = time.monotonic()
            if last_anime_release_check == 0.0 or time.monotonic() - last_anime_release_check >= ANIME_RELEASE_INTERVAL_SECONDS:
                try:
                    from media_library import library as media_store
                    notified_count = media_store.dispatch_anime_release_notifications()
                    if notified_count:
                        print(f'[AnimeReleases] Sent {notified_count} Telegram release alert(s)')
                except Exception as error:
                    print(f'[AnimeReleases] Check note: {type(error).__name__}')
                last_anime_release_check = time.monotonic()
            time.sleep(90)
    def scheduled():
        while True:
            try:
                run_pending_tasks()
            except Exception as error:
                print(f'[Scheduler] Retry on next tick: {type(error).__name__}')
            time.sleep(20)
    threading.Thread(target=sync, daemon=True, name='hevy-sync').start()
    threading.Thread(target=scheduled, daemon=True, name='app-scheduler').start()


def run():
    import uvicorn
    uvicorn.run('api:app', host='0.0.0.0', port=int(os.getenv('PORT', '8080')))
