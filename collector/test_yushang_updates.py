"""Offline fixtures contain a disposable test public key and proof only; no private key."""
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, build_opener, ProxyHandler
import copy, json, sqlite3, tempfile, threading, time, unittest
import yushang_admin as admin
import yushang_collector as hub
import yushang_updates as updates
import yushang_access as access

MODULUS='d9c333efd392695764b7f3b5c9dd6dd9a795a3b52476e5b651f5d8091ddf88024140b8db83ff3c04451eb22703a0fffda0e8846c65875c440d0485411c7662f66f1f1e1a25afcc7f5ec264c9b973dd22a741b3cd111932229d8e79ee93875c5197568b533e031d5fa76a2f2181582b7fac0099596e73f864e6c698b5ae8d8bc3b19e50744be099271bf96c9b87176117132ec85093f334b57af055648913026490c2889bfc066a6440b586971a3a2067ec890658a472b17ce1e7ae0cfdcdfe0216531b1cd57eda0a437f770d42f4e4b7e5f1fa0c483173638e2f0f85f88614171cb4f4d9fcc09487b0eb35862870bf64b28b89fae207ace2e4b90fab918c00a00326158f3160596912aada8576b9607a7690d06b6630d4128bba5b301ab51fe6ba15f10ed38c805e894c4518300d14ad5304fcb2013ca5520ff0090a510fbd0f5d180158021dc9d8eb7fe0b7d7aa6dfe0b80488bb28f6e826e5231db5f9f4d4daa84322503b52f5f404416555ef0cd87f31062eb9553613b91881651a5886475'
SIGNED={'payload': '{"schema":"antitone.release/v1","release":"0.11.2","collector":{"version":"0.11.1","api":1},"desktop":{"version":"0.11.2","min_collector":"0.11.1","api":1,"notes":"隔离验收 · 仅桌面修复","packages":{"darwin-aarch64":{"url":"https://antione.cc/updates/0.11.2/mac.pkg","bytes":42,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}}}', 'signature': '90dafba1b5230ac136b7ff1e599e9f4bd6d0f07fadb817d7862df6e70cd09a1d21693f97488616a97d6028ab40a2b54f2dd4e34f1c2ede5d345026808a94aef5979402e5f6cc490ca36c287121063c619ab9ff1c106174c9c084bf01f64969fdb963449e73882bad432aa7bf5e43f39694f4dbfbfa93d5b9bba7a0737c321890a9dfb2b25231c0bd49b270b808e290fdd854f5f16885cb72179ffc667faa00bf2315d0232fa91a7e07d9d054968f8c56cf1afb76fe6c0e1716330099941735c091b560aa421eb6dfb70dad58334ca9765b29e1e7b86fc87017c61923d9af7aac29d32bfb166bb121f238dd250b59ed885121e258551d0acef2ecd063e45d3e92f16dc0d0462e3a45c28ca1cd0a236368fefc134a14df2089906c097845c20e5d0a17eaf058371f1d207faf9f8d71e0462946dbabcd10ab95a20f186e5de3e40fcf98148db610714171207e746ef96de2fee06d6889bf5554e7d2ab4f4ed0bd3e8a2222aea1ad453cbcb128ac9811dd388144dbed6718ef27a15bc63646a5b199'}


class YushangReleaseVersionTests(unittest.TestCase):
    def test_yushang_current_version_and_legacy_manifest(self):
        yushang_root=Path(__file__).resolve().parents[1]
        yushang_version=updates.YUSHANG_VERSION
        for yushang_path in ('package.json','src-tauri/tauri.conf.json'):
            self.assertEqual(json.loads((yushang_root/yushang_path).read_text('utf-8'))['version'],yushang_version)
        self.assertTrue(updates._matches({'collector':{'version':yushang_version,'api':updates.YUSHANG_API}}))
        self.assertFalse(updates._matches(json.loads(SIGNED['payload'])))


class YushangReleaseTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory();self.addCleanup(temp.cleanup)
        self.db=Path(temp.name)/'qa.db';hub.yushang_init_db(self.db)
        # The offline signed fixture models a 0.11.1 -> 0.11.2 transition, not the current release.
        for override in (patch.object(updates,'YUSHANG_VERSION',json.loads(SIGNED['payload'])['collector']['version']),
                         patch.object(updates,'_public_key',return_value=int(MODULUS,16)),
                         patch.object(updates,'_fetch',return_value=json.dumps(SIGNED).encode()),
                         patch.dict('os.environ',{'ANTITONE_PUSH_WEBHOOK':''})):
            override.start();self.addCleanup(override.stop)
        self.server=hub.YushangServer(0,self.db,[],lan=False)
        self.addCleanup(self.server.server_close)
        self.server.admin=admin.YushangAdmin(self.server,hub,start_paused=True)
        self.addCleanup(self.server.yushang_stop.set)
        self.u=self.server.admin.updates
        self.base='http://127.0.0.1:'+str(self.server.server_port)
        self.key=access.yushang_key_action(self.db,{'action':'create','name':'isolated'})['api_key']
        threading.Thread(target=self.server.serve_forever,kwargs=dict(poll_interval=.02),daemon=True).start()
        self.addCleanup(self.server.shutdown)

    def req(self,path,body=None,key=True,csrf=True,expect=200):
        headers={'Origin':self.base,'Content-Type':'application/json'}
        if key:headers['X-API-Key']=self.key
        if csrf:headers['X-Antitone-CSRF']=self.server.admin.csrf
        try:resp=build_opener(ProxyHandler({})).open(Request(self.base+path,json.dumps(body).encode() if body else None,headers),timeout=5)
        except HTTPError as exc:resp=exc
        with resp:
            self.assertEqual(resp.status,expect)
            return json.load(resp)

    def settle(self,action='check',**args):
        self.req('/admin/api/updates',dict(action=action,**args))
        for _ in range(200):
            if not self.u.busy:return self.req('/admin/api/updates')
            time.sleep(.02)
        self.fail('timeout')

    def test_real_signature_and_malformed_manifests(self):
        doc=updates.yushang_verify(SIGNED)
        self.assertEqual(doc['release'],'0.11.2')
        for entry in [dict(SIGNED,payload=SIGNED['payload']+' '),dict(SIGNED,signature='f'*768),dict(SIGNED,k='x'),dict(SIGNED,signature='00')]:
            with self.assertRaises(ValueError):updates.yushang_verify(entry)
        for key,value in [('api',True),('api',2),('min_collector','0.11.2'),('version','0.011.5')]:
            with self.assertRaises(ValueError):updates.yushang_validate_document(dict(doc,desktop=dict(doc['desktop'],**{key:value})))
        for url in ['https://evil.example/mac.pkg','https://antione.cc/updates/a/../b.pkg','http://antione.cc/updates/a.pkg','https://antione.cc/updates/a.exe']:
            with self.assertRaises(ValueError):updates._package(dict(url=url,bytes=99,sha256='c'*64),'.pkg')
        with self.assertRaises(ValueError):updates._package(dict(url='https://antione.cc/updates/a.pkg',bytes=True,sha256='c'*64),'.pkg')

    def test_authorization_and_unconfigured(self):
        self.req('/v1/system/version',key=False,expect=401)
        self.req('/admin/api/updates',{'action':'check'},csrf=False,expect=403)
        self.req('/admin/api/updates',{'action':'check','url':'https://example.org'},expect=400)
        with patch.object(updates,'_public_key',return_value=None):
            u=updates.YushangUpdates(self.server.admin);u.start();self.assertEqual(u.state()['status'],'unconfigured')
            with self.assertRaises(ValueError):u.action({'action':'check'})
            self.assertIsNone(u.public()['desktop']);updates._fetch.assert_not_called()

    def test_approval_restart_and_rollback(self):
        route='/v1/system/version'
        self.assertIsNone(self.req(route)['desktop']);updates._fetch.assert_not_called()
        result=self.settle();self.assertEqual(result['candidate']['action'],'approve');self.assertIsNone(self.req(route)['desktop'])
        self.assertTrue(self.req('/admin/api/state')['update_available'])
        for body in [dict(action='apply',release='0.11.2'),dict(action='apply',release='0.11.3',confirm=True)]:
            self.req('/admin/api/updates',body,expect=400)
        result=self.settle('apply',confirm=True,release='0.11.2');self.assertEqual(result['status'],'released')
        self.assertEqual(self.req(route)['desktop'],SIGNED);self.assertEqual(updates._fetch.call_count,1)
        restarted=updates.YushangUpdates(self.server.admin)
        self.assertEqual(restarted.public()['desktop'],SIGNED)
        self.assertEqual(self.settle()['status'],'current');self.assertFalse(self.u.available)
        with patch.object(updates,'YUSHANG_VERSION','0.10.0'):
            self.assertIsNone(restarted.public()['desktop'])
            self.assertIsNone(self.req(route)['desktop'])
        self.server.yushang_upgrading.set();self.assertIsNone(self.req(route)['desktop'])
        self.req('/admin/api/updates',{'action':'check'},expect=503)
        self.assertEqual(self.req('/admin/api/ai')['today_calls'],0)

    def test_new_collector_required_source_is_not_overwritten(self):
        with patch.object(updates,'YUSHANG_VERSION','0.10.0'):
            self.assertEqual(self.settle()['candidate']['action'],'manual')
            self.req('/admin/api/updates',dict(action='apply',release='0.11.2',confirm=True),expect=400)
            self.assertIsNone(self.req('/v1/system/version')['desktop'])

    def test_bad_feed_and_health_fail_closed(self):
        updates._fetch.return_value=json.dumps(dict(SIGNED,payload='{}')).encode()
        self.assertEqual(self.settle()['status'],'failed');self.assertFalse(self.u.available)
        updates._fetch.return_value=json.dumps(SIGNED).encode();self.settle()
        with patch.object(self.u,'_probe',return_value=False):
            self.assertEqual(self.settle('apply',confirm=True,release='0.11.2')['status'],'failed')
        self.assertIsNone(self.u.public()['desktop']);self.assertFalse(self.server.yushang_stop.is_set())
        self.u.manager._yushang_write(self.u.path,{'approved':dict(SIGNED,payload='{}')})
        self.assertTrue(updates.YushangUpdates(self.server.admin).blocked)

    def test_unsafe_package_cannot_restart(self):
        doc=json.loads(SIGNED['payload']);doc['collector'].update(version='0.11.2',package={'url':'https://antione.cc/updates/v2.zip','sha256':'f'*64,'bytes':128})
        self.u.mode='standalone';self.u.supervised=True
        with patch.object(updates,'yushang_verify',return_value=doc):
            self.assertEqual(self.settle()['candidate']['action'],'upgrade');updates._fetch.return_value=b'x'*128
            self.assertEqual(self.settle('apply',release='0.11.2',confirm=True)['status'],'failed')
        self.assertFalse(self.server.yushang_upgrading.is_set());self.assertFalse(self.server.yushang_stop.is_set())
        self.assertIsNone(self.u.public()['desktop'])

    def test_mobile_notice_is_opt_in_and_deduplicated(self):
        from yushang_push import YushangPush
        worker=self.server.admin.push
        self.settle();self.assertFalse(worker.state()['items'])
        with patch('yushang_push.yushang_deliver',return_value=('sent','ok')) as sender:
            worker.action(dict(action='save',revision=0,confirm=True,enabled=True,platform='custom',url='https://example.org/test-only',kinds=['update'],start='00:00',end='00:00'))
            self.settle();self.settle()
            for _ in range(80):
                if sender.called:break
                time.sleep(.05)
            self.assertEqual(sender.call_count,1)
            self.assertEqual([r['kind'] for r in worker.state()['items']],['update'])
            self.assertIsNone(self.u.public()['desktop'])

    def test_unsigned_supervisor_reports_mode_without_feed(self):
        with patch.object(updates,'_public_key',return_value=None),patch('yushang_supervisor.yushang_managed',return_value=True):
            instance=updates.YushangUpdates(self.server.admin);instance.start()
            self.assertEqual(instance.state()['mode'],'standalone')
            self.assertEqual(instance.state()['status'],'unconfigured')
            self.assertIsNone(instance.public()['desktop']);updates._fetch.assert_not_called()
