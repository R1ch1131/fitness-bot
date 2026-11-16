"""Short, private, same-day dashboard cache with one refresh per scope."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from functools import wraps
from hashlib import sha256
from threading import Condition
from time import monotonic

_condition = Condition()
_entries = {}
_pending = set()
_generation = 0
TTL = 60


def clear_dashboard_cache():
    global _generation
    with _condition:
        _entries.clear()
        _generation += 1
        _condition.notify_all()


def cached_dashboard(build):
    @wraps(build)
    def read(request):
        day = datetime.now(timezone(timedelta(hours=6))).date().isoformat()
        key = (day, sha256(request.headers.get('authorization', '').encode()).hexdigest())
        with _condition:
            while key in _pending:
                _condition.wait()
            hit = _entries.get(key)
            if hit and monotonic() - hit[0] < TTL:
                return deepcopy(hit[1])
            _pending.add(key)
            generation = _generation
        try:
            data = build(request)
            with _condition:
                if generation == _generation and data.get('date') == day:
                    if len(_entries) >= 16:
                        _entries.pop(next(iter(_entries)))
                    _entries[key] = (monotonic(), deepcopy(data))
            return data
        finally:
            with _condition:
                _pending.discard(key)
                _condition.notify_all()
    return read
