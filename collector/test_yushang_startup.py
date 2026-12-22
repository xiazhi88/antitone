"""Test startup, UI key state and isolation with a fake system store only."""
from pathlib import Path
import json
import shutil
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import yushang_collector as hub
import yushang_model_vault as vault
from yushang_ai import YushangAI
from yushang_admin import YushangAdmin


class YushangStartupTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Path(tmp.name)/'test.sqlite3'
        self.keys = {}
        for name, callback in (('backend',lambda:'macos'),('load',self.keys.get),('store',self.store),
                               ('forget', lambda account:self.keys.pop(account,None))):
            mock = patch.object(vault,'yushang_'+name,side_effect=callback)
            mock.start()
            self.addCleanup(mock.stop)
        hub.yushang_init_db(self.db)
        self.restart()

    def store(self, account, value):
        self.assertNotIn(account,self.keys)
        self.assertRegex(account,'^[a-f0-9]{64}$')
        self.keys[account]=value

    def restart(self):
        self.ai = YushangAI(self.db,threading.Event(),lambda *_:None)

    def save(self, **fields):
        if 'id' not in fields:
            fields.setdefault('base_url','https://example.invalid/v1')
            fields.update(name='Sample',model='fixture')
        return self.ai.action({'action':'model.save',**fields})['model']

    def test_restart_model_separate_from_default_and_copy(self):
        fake = 'local-only-non-secret-1'
        m = self.save(api_key=fake,remember_key=True)
        self.assertEqual(m['key_storage'],'saved')
        self.save(id=m['id'],concurrency=11,api_key='')
        self.restart();s=self.ai.state();self.assertTrue(s['models'][0]['has_key']);self.assertFalse(s['has_key'])
        self.assertEqual(s['models'][0]['key_storage'],'saved');self.assertEqual(s['models'][0]['concurrency'],11)
        self.assertNotIn(fake,json.dumps(s));self.assertNotIn(fake.encode(),self.db.read_bytes())
        other=self.db.with_name('new.sqlite3');shutil.copyfile(self.db,other)
        isolated=YushangAI(other,threading.Event(),lambda *_:None);entry=isolated.state()['models'][0]
        self.assertEqual(entry['key_storage'],'unavailable');self.assertFalse(entry['has_key'])
        self.assertFalse(isolated._yushang_model_keys)
        self.assertTrue(self.save(id=m['id'],remember_key=False)['has_key']);self.assertFalse(self.keys)
        self.restart();self.assertFalse(self.ai.state()['models'][0]['has_key'])

    def test_gateway_change_remove_and_clear(self):
        item=self.save(api_key='dummy-local-first',remember_key=True);mid=item['id']
        self.ai.action(dict(action='binding',task='annotation',model_ids=[mid],strategy='priority'))
        with self.assertRaises(ValueError):self.save(id=mid,base_url='https://new.invalid')
        self.assertEqual(len(self.keys),1)
        self.save(id=mid,base_url='https://new.invalid',api_key='dummy-local-second',remember_key=True)
        self.assertEqual(list(self.keys.values()),['dummy-local-second']);self.restart()
        self.assertTrue(self.ai.state()['bindings']['annotation']['needs_confirmation'])
        self.assertFalse(self.save(id=mid,clear_key=True)['has_key']);self.assertFalse(self.keys)
        self.save(id=mid,api_key='dummy-local-third',remember_key=True)
        self.ai.action(dict(action='model.remove',id=mid));self.assertFalse(self.keys)
        self.restart();self.assertFalse(self.ai.state()['models'])

    def test_unreadable_and_failed_save_never_fake_success(self):
        mid=self.save(api_key='fake-a',remember_key=True)['id']
        with patch.object(vault,'yushang_load',side_effect=vault.YushangVaultError('fake-a')):
            self.restart();s=self.ai.state();self.assertEqual(s['models'][0]['key_storage'],'unavailable')
            self.assertFalse(s['models'][0]['has_key']);self.save(id=mid,timeout=30)
        self.restart();self.assertTrue(self.ai.state()['models'][0]['has_key'])
        with patch.object(vault,'yushang_store',side_effect=vault.YushangVaultError('fake-leak')):
            with self.assertRaisesRegex(ValueError,'保存失败') as err:
                self.save(id=mid,api_key='fake-leak',remember_key=True,timeout=40)
            self.assertNotIn('fake-leak',str(err.exception))
        self.restart();self.assertEqual(self.ai.state()['models'][0]['timeout'],30)
        self.assertEqual(list(self.keys.values()),['fake-a'])
        self.assertNotIn(b'fake-leak',self.db.read_bytes())

    def test_default_only_memory_and_remember(self):
        self.ai.action(dict(action='settings',model='demo',base_url='https://api.invalid',api_key='dummy-local'))
        self.assertEqual(self.ai.state()['key_storage'],'session');self.assertFalse(self.keys)
        self.ai.action(dict(action='settings',remember_key=True));self.restart()
        self.assertTrue(self.ai.state()['has_key']);self.assertEqual(self.ai.state()['key_storage'],'saved')
        self.ai.action(dict(action='settings',daily_limit=2));self.restart();self.assertTrue(self.ai.state()['has_key'])
        self.ai.action(dict(action='settings',clear_key=True));self.restart();self.assertFalse(self.keys)
        with patch.object(vault,'yushang_backend',return_value='memory'):
            self.restart()
            with self.assertRaisesRegex(ValueError,'系统凭据库'):self.save(api_key='dummy-only',remember_key=True)
            self.assertFalse(self.ai.state()['models']);self.assertEqual(self.save(api_key='dummy-only')['key_storage'],'session')
            self.restart();self.assertFalse(self.ai.state()['models'][0]['has_key'])

    def test_session_pause_and_old_paused_flag_do_not_poison_next_start(self):
        item=self.save(api_key='only-fake',remember_key=True)
        fixture=self.db.parent/'feed.xml'
        fixture.write_text('<rss version="2.0"><channel><item><title>本地启动验收</title><link>https://example.invalid/article</link><pubDate>Fri, 11 Dec 2026 04:00:00 GMT</pubDate></item></channel></rss>')
        feed=hub.YushangSource('本地', '', fixture, 'https://example.invalid/',300)
        for paused in [True,False,False]:
            with hub.YushangServer(0,self.db,[]) as srv:
                admin=YushangAdmin(srv,hub,[feed],start_paused=paused)
                try:
                    state=admin.state();self.assertEqual(state['paused'],paused)
                    self.assertTrue(state['ai']['has_key']);self.assertFalse(state['ai']['legacy_has_key'])
                    if paused:
                        self.assertFalse(admin.workers)
                        (admin.root/'schedule.json').touch(mode=0o600)
                        (admin.root/'schedule.json').write_text('{"paused":true}')
                    else:
                        end=time.monotonic()+5
                        while time.monotonic()<end and not admin.logs:time.sleep(.04)
                        self.assertTrue(admin.logs);self.assertEqual(admin.logs[0]['status'],'ok')
                        self.assertEqual(admin.state()['stats']['total'],1)
                        admin.action({'action':'pause','paused':True,'revision':state['revision']})
                        self.assertTrue(admin.paused);self.assertFalse(admin.workers)
                finally:
                    srv.yushang_stop.set();admin.ai._yushang_thread.join(4)
