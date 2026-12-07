import copy
import json
import os
import unittest
from datetime import datetime
from unittest.mock import MagicMock, patch

import notification_settings as ns
import push_service
import telegram_bot as tg


class TelegramReadingParseTests(unittest.TestCase):
    def test_parses_set_and_add_variants(self):
        self.assertEqual(tg.parse_reading_update("стр 180"), ("set", 180))
        self.assertEqual(tg.parse_reading_update("на 195 странице"), ("set", 195))
        self.assertEqual(tg.parse_reading_update("Дочитал до 210"), ("set", 210))
        self.assertEqual(tg.parse_reading_update("220 стр"), ("set", 220))
        self.assertEqual(tg.parse_reading_update("/page 150"), ("set", 150))
        self.assertEqual(tg.parse_reading_update("+15 стр"), ("add", 15))
        self.assertEqual(tg.parse_reading_update("прочитал 25 страниц"), ("add", 25))
        self.assertIsNone(tg.parse_reading_update("180", allow_bare_number=False))
        self.assertEqual(tg.parse_reading_update("180", allow_bare_number=True), ("set", 180))
        self.assertIsNone(tg.parse_reading_update("как тренировка?"))

    def test_apply_reading_update_updates_active_book(self):
        book = {"id": "b1", "title": "Дисциплина — это судьба", "status": "reading", "current_page": 150, "total_pages": 350}
        updated_book = {**book, "current_page": 180}
        mock_bm = MagicMock()
        mock_bm.get_books.return_value = [book]
        mock_bm.update_book.return_value = updated_book
        with patch("books_manager.BooksManager", return_value=mock_bm), \
             patch.object(tg, "_clear_reading_prompt"):
            reply = tg.apply_reading_update("set", 180, chat_id=12345)
        mock_bm.update_book.assert_called_once_with("b1", current_page=180)
        self.assertIn("180 из 350", reply)
        self.assertIn("Привычка чтения", reply)


class TelegramRoutingTests(unittest.TestCase):
    def test_web_push_disabled_by_default_and_reversible(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("ENABLE_WEB_PUSH", None)
            self.assertFalse(push_service.is_web_push_enabled())
        with patch.dict(os.environ, {"ENABLE_WEB_PUSH": "1"}):
            self.assertTrue(push_service.is_web_push_enabled())

    def test_weekly_notification_routes_to_telegram_without_web_push(self):
        settings = copy.deepcopy(ns.DEFAULTS)
        store = {}
        ns._delivery_memory = None
        ns._delivery_dirty = False
        sunday = datetime(2026, 11, 1, 12, 5, tzinfo=ns.TZ)
        with patch.object(ns, "get_settings", return_value=settings), \
             patch.object(ns, "_read", side_effect=lambda k, d: copy.deepcopy(store.get(k, d))), \
             patch.object(ns, "_write", side_effect=lambda k, v: store.update({k: copy.deepcopy(v)})), \
             patch("push_service.send_push_notification") as web_push, \
             patch("telegram_bot.send_weekly_report_notification", return_value=1) as tg_weekly:
            os.environ.pop("ENABLE_WEB_PUSH", None)
            ns.dispatch_scheduled_push(sunday)
        tg_weekly.assert_called_once()
        web_push.assert_not_called()

    def test_webhook_rejects_invalid_secret_and_processes_valid_update(self):
        mock_bot = MagicMock()
        update_json = json.dumps({"update_id": 1, "message": {"message_id": 1, "date": 1700000000, "chat": {"id": 42, "type": "private"}, "text": "/start"}}).encode("utf-8")
        with patch.dict(os.environ, {"TELEGRAM_TOKEN": "123:test-token"}), \
             patch.object(tg, "get_bot", return_value=mock_bot):
            with self.assertRaises(PermissionError):
                tg.process_webhook_update(update_json, "wrong-secret")
            ok = tg.process_webhook_update(update_json, tg.get_webhook_secret())
        self.assertTrue(ok)
        mock_bot.process_new_updates.assert_called_once()


if __name__ == "__main__":
    unittest.main()
