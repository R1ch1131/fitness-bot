import unittest
import types
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from unittest.mock import Mock, patch
from datetime import datetime, timezone, timedelta
import dashboard_cache as cache
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

class DashboardCacheTests(unittest.TestCase):
 def setUp(self):
  cache.clear_dashboard_cache()
  self.day=datetime.now(timezone(timedelta(hours=6))).date().isoformat()
  self.request=types.SimpleNamespace(headers={})
 def test_cache_reuses_response_without_mutable_aliases_and_expires(self):
  build=Mock(return_value={'date':self.day,'nutrition':{'calories':123}})
  read=cache.cached_dashboard(build)
  with patch.object(cache,'monotonic',return_value=100):
   first=read(self.request);first['nutrition']['calories']=999
   self.assertEqual(read(self.request)['nutrition']['calories'],123)
   build.assert_called_once()
  with patch.object(cache,'monotonic',return_value=161):read(self.request)
  self.assertEqual(build.call_count,2)
 def test_auth_scopes_and_invalidation(self):
  build=Mock(return_value={'date':self.day});read=cache.cached_dashboard(build)
  read(self.request);read(types.SimpleNamespace(headers={'authorization':'Bearer other'}))
  self.assertEqual(build.call_count,2)
  cache.clear_dashboard_cache();read(self.request)
  self.assertEqual(build.call_count,3)
 def test_simultaneous_requests_share_one_build(self):
  entered,release=Event(),Event()
  def build(request):
   entered.set();self.assertTrue(release.wait(3));return {'date':self.day}
  mock=Mock(side_effect=build);read=cache.cached_dashboard(mock)
  with ThreadPoolExecutor(max_workers=2) as pool:
   first=pool.submit(read,self.request);self.assertTrue(entered.wait(3))
   second=pool.submit(read,self.request);release.set()
   self.assertEqual(first.result(3),second.result(3))
  mock.assert_called_once()
 def test_failures_do_not_poison_cache(self):
  build=Mock(side_effect=[RuntimeError('down'),{'date':self.day}]);read=cache.cached_dashboard(build)
  with self.assertRaises(RuntimeError):read(self.request)
  self.assertEqual(read(self.request)['date'],self.day)
 def test_previous_day_is_not_reused(self):
  clock=Mock();clock.now.return_value=datetime(2026,11,16,23,59)
  build=Mock(return_value={'date':'2026-11-16'});read=cache.cached_dashboard(build)
  with patch.object(cache,'datetime',clock):
   read(self.request);clock.now.return_value=datetime(2026,11,17,0,1)
   build.return_value={'date':'2026-11-17'}
   self.assertEqual(read(self.request)['date'],'2026-11-17')
  self.assertEqual(build.call_count,2)
 def test_fastapi_signature_still_accepts_request(self):
  app=FastAPI()
  @app.get('/dashboard')
  @cache.cached_dashboard
  def dashboard(request: Request):
   return {'date':self.day, 'scope':request.headers.get('authorization')}
  client=TestClient(app)
  self.assertEqual(client.get('/dashboard',headers={'Authorization':'Bearer test'}).json()['scope'],'Bearer test')
