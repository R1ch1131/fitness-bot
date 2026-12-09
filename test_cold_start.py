import ast
import hashlib
import os
import unittest
from pathlib import Path
from unittest.mock import patch
import app_runtime

class ColdStartTests(unittest.TestCase):
    def test_launcher_has_no_telegram_dependency(self):
        source = Path('bot.py').read_text(encoding='utf-8')
        self.assertNotIn('telebot', source)
        self.assertNotIn('TELEGRAM', source)
        ast.parse(Path('trainer_runtime.py').read_text(encoding='utf-8'))
        self.assertNotIn('telebot', Path('requirements.txt').read_text().lower())

    def test_startup_never_waits_for_external_sync(self):
        with patch.object(app_runtime, '_started', False), patch.object(app_runtime.threading, 'Thread') as thread:
            app_runtime.start_background_services()
            app_runtime.start_background_services()
            self.assertEqual(thread.call_count, 2)
            self.assertEqual(thread.return_value.start.call_count, 2)

    def test_scheduler_key_only_accepts_scoped_credential(self):
        key = 'a' * 40
        derived = hashlib.sha256(('fitpulse-scheduler-v1\0' + key).encode()).hexdigest()
        with patch.dict(os.environ, {'HEALTH_IMPORT_TOKEN': key}):
            self.assertTrue(app_runtime.authorize_scheduler('Bearer ' + derived))
            self.assertFalse(app_runtime.authorize_scheduler('Bearer ' + key))
            self.assertFalse(app_runtime.authorize_scheduler(None))

    def test_scheduler_tick_waits_for_sync_and_checks_new_workouts(self):
        import sys
        import types
        order = []
        app_runtime._sync_ready.clear()
        fake_trainer = types.SimpleNamespace(
            check_for_new_workouts_and_sync=lambda: order.append('hevy_sync'),
            dispatch_checkin_if_due=lambda: order.append('checkin'),
        )

        def finish_sync():
            app_runtime._sync_ready.set()

        timer = app_runtime.threading.Timer(0.05, finish_sync)
        timer.start()
        try:
            with patch.dict(sys.modules, {'trainer_runtime': fake_trainer}), \
                 patch('evening_report.dispatch_pending_tests', side_effect=lambda: order.append('tests')), \
                 patch('notification_settings.dispatch_scheduled_push', side_effect=lambda: order.append('scheduled')), \
                 patch('custom_reminders.dispatch_custom_pushes', side_effect=lambda: order.append('custom')), \
                 patch('push_test_queue.dispatch_test_pushes', side_effect=lambda: order.append('push_tests')):
                self.assertEqual(app_runtime.run_pending_tasks(wait_for_sync=True), 'ok')
        finally:
            timer.cancel()
        self.assertIn('hevy_sync', order)
        self.assertLess(order.index('hevy_sync'), order.index('checkin'))

if __name__ == '__main__':
    unittest.main()
