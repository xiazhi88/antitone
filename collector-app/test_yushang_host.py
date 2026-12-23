"""Exercise the staged bundle in a clean temporary profile. No real feed or settings."""
import hashlib
import http.client
import json
import os
from pathlib import Path
import queue
import socket
import subprocess
import sys
import tempfile
import threading
import unittest

YUSHANG_BUNDLE = Path(sys.argv.pop(1)).resolve()
YUSHANG_PY = YUSHANG_BUNDLE / ('runtime/python.exe' if os.name == 'nt' else 'runtime/bin/python3')
YUSHANG_RUN = YUSHANG_BUNDLE / 'host/yushang_host.py'
YUSHANG_FIXTURE = '''import sys, pathlib, threading, ssl
from pathlib import Path
sys.path.insert(0,sys.argv[1]);import yushang_host as host
sys.path.insert(0,str(host.YUSHANG_ENGINE))
import zoneinfo
if sys.platform=='win32':zoneinfo.reset_tzpath([str(host.YUSHANG_ENGINE.parent/'zones')])
import yushang_markets as market
assert [market._yushang_quote_time(d,'usAAPL').utcoffset().total_seconds()/3600 for d in ('2026-07-01 15:00:00','2026-12-01 15:00:00')]==[-4,-5]
assert ssl.create_default_context().verify_mode==ssl.CERT_REQUIRED
assert sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode
sys.addaudithook(host.yushang_isolate)
try:
 host.yushang_run(Path(sys.argv[2]),int(sys.argv[3]),False,True,threading.Event());host.yushang_report('stopped')
except host.YushangLaunchError as e:
 host.yushang_report('error',code=str(e));sys.exit(1)
'''


class YushangTestHost(unittest.TestCase):
    def setUp(self):
        self.yushang_tmp = tempfile.TemporaryDirectory(prefix='Antitone 隔离 ')
        self.addCleanup(self.yushang_tmp.cleanup)
        self.yushang_base = Path(self.yushang_tmp.name)
        self.yushang_env = {yushang_name:os.environ[yushang_name] for yushang_name in ('SYSTEMROOT','WINDIR','SystemRoot','COMSPEC') if yushang_name in os.environ}
        self.yushang_env.update({yushang_name:str(self.yushang_base) for yushang_name in ('HOME','TMPDIR','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA')})
        self.yushang_env['PATH'] = str(self.yushang_base)

    def yushang_launch(self, yushang_port=0, yushang_verify=False):
        yushang_args = [YUSHANG_PY, '-I','-B','-S','-X','utf8']
        if yushang_verify:
            yushang_args.extend([YUSHANG_RUN,'--verify'])
        else:
            yushang_args.extend(['-c',YUSHANG_FIXTURE,YUSHANG_RUN.parent,self.yushang_base/'state',str(yushang_port)])
        yushang_proc = subprocess.Popen(yushang_args,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                                        cwd=self.yushang_base,env=self.yushang_env)
        def yushang_close():
            yushang_proc.stdin.close()
            yushang_proc.wait(timeout=30)
            yushang_proc.stdout.close()
            yushang_proc.stderr.close()
        self.addCleanup(yushang_close)
        yushang_proc.events = queue.Queue()
        def yushang_collect():
            for yushang_line in yushang_proc.stdout:
                yushang_proc.events.put(json.loads(yushang_line))
            yushang_proc.events.put(None)
        threading.Thread(target=yushang_collect, daemon=True).start()
        return yushang_proc

    def yushang_event(self,yushang_proc,yushang_expected):
        yushang_got = yushang_proc.events.get(timeout=20)
        if yushang_got is None:
            self.fail('host exited: '+yushang_proc.stderr.read().decode(errors='replace')[-540:])
        self.assertEqual(yushang_got['state'],yushang_expected)
        self.assertNotIn('csrf',yushang_got)
        self.assertNotIn('api_key',yushang_got)
        return yushang_got

    def yushang_send(self,yushang_proc,yushang_command):
        yushang_proc.stdin.write((yushang_command+'\n').encode());yushang_proc.stdin.flush()

    def yushang_call(self,yushang_path,yushang_status=200,yushang_body=None,yushang_key=None,yushang_csrf=None):
        yushang_c=http.client.HTTPConnection('127.0.0.1',self.yushang_port,timeout=5)
        yushang_headers={'Content-Type':'application/json'}
        if yushang_key:yushang_headers['X-API-Key']=yushang_key
        if yushang_csrf:yushang_headers.update({'Origin':f'http://127.0.0.1:{self.yushang_port}','X-Antitone-CSRF':yushang_csrf})
        try:
            yushang_c.request('POST' if yushang_body else 'GET',yushang_path,json.dumps(yushang_body) if yushang_body else None,yushang_headers)
            yushang_r=yushang_c.getresponse();yushang_data=yushang_r.read();self.assertEqual(yushang_r.status,yushang_status)
            return json.loads(yushang_data) if yushang_r.getheader('Content-Type','').startswith('application/json') else yushang_data
        finally:yushang_c.close()

    def test_yushang_dual_lock_and_port(self):
        yushang_a=self.yushang_launch();self.yushang_port=self.yushang_event(yushang_a,'paused')['port']
        for yushang_port,yushang_reason in [(0,'locked'),(self.yushang_port,'port')]:
            yushang_b=self.yushang_launch(yushang_port)
            self.assertEqual(self.yushang_event(yushang_b,'error')['code'],yushang_reason)
            self.assertEqual(yushang_b.wait(10),1)
            self.assertEqual(self.yushang_call('/healthz')['status'],'ok')

    def test_yushang_menu_and_api(self):
        yushang_a=self.yushang_launch(yushang_verify=True);yushang_msg=self.yushang_event(yushang_a,'paused')
        self.assertFalse(yushang_msg['lan']);self.assertEqual(yushang_msg['addresses'],[]);self.yushang_port=yushang_msg['port']
        self.assertIn(b'Antitone',self.yushang_call('/admin'));self.assertIn(b'Antitone',self.yushang_call('/docs'))
        yushang_state=self.yushang_call('/admin/api/state')
        self.assertEqual(len([yushang_item for yushang_item in yushang_state['sources'] if yushang_item['enabled'] and yushang_item['kind']=='rss']),6)
        self.assertEqual(sum(yushang_item['enabled'] and yushang_item['kind']=='channel' for yushang_item in yushang_state['sources']),6)
        self.assertTrue(all(yushang_item['builtin'] and yushang_item['shareable'] and yushang_item['customer_shared'] for yushang_item in yushang_state['sources']))
        self.assertFalse(self.yushang_call('/admin/api/merchant')['workspace']['running'])
        self.assertFalse(self.yushang_call('/admin/api/keys')['lan']);self.yushang_call('/v1/news',401)
        self.yushang_call('/admin/api/keys',403,{'action':'create','name':'test'})
        for yushang_cmd,yushang_status in [('status','paused'),('resume','ready'),('pause','paused')]:
            self.yushang_send(yushang_a,yushang_cmd);self.yushang_event(yushang_a,yushang_status)
            self.assertEqual(self.yushang_call('/admin/api/state')['paused'],yushang_status=='paused')
        yushang_current=self.yushang_call('/admin/api/state')
        self.yushang_call('/admin/api/action',200,{'action':'pause','paused':False,'revision':yushang_current['revision']},yushang_csrf=yushang_current['csrf'])
        self.yushang_event(yushang_a,'ready');self.yushang_send(yushang_a,'pause');self.yushang_event(yushang_a,'paused')
        self.yushang_send(yushang_a,'unsafe');self.assertEqual(self.yushang_event(yushang_a,'error')['code'],'command');self.yushang_event(yushang_a,'paused')
        self.yushang_send(yushang_a,'stop');self.yushang_event(yushang_a,'stopping');self.yushang_event(yushang_a,'stopped');self.assertEqual(yushang_a.wait(15),0)

    def test_yushang_restart_and_eof(self):
        yushang_a=self.yushang_launch();self.yushang_port=self.yushang_event(yushang_a,'paused')['port']
        yushang_key=self.yushang_call('/admin/api/keys',200,{'action':'create','name':'temporary'},yushang_csrf=self.yushang_call('/admin/api/state')['csrf'])['api_key']
        self.yushang_call('/v1/news',yushang_key=yushang_key)
        yushang_a.stdin.close();self.assertEqual(yushang_a.wait(18),0)
        yushang_b=self.yushang_launch();self.yushang_port=self.yushang_event(yushang_b,'paused')['port']
        self.yushang_call('/v1/news',yushang_key=yushang_key);self.assertEqual(len(self.yushang_call('/admin/api/keys')['items']),1)
        self.assertNotIn(yushang_key.encode(),(self.yushang_base/'state/news.sqlite3').read_bytes())

    def test_yushang_preset_controls_persist(self):
        yushang_first=self.yushang_launch();self.yushang_port=self.yushang_event(yushang_first,'paused')['port']
        def yushang_state():return self.yushang_call('/admin/api/state')
        def yushang_do(yushang_action,yushang_result=200,**yushang_fields):
            yushang_now=yushang_state()
            return self.yushang_call('/admin/api/action',yushang_result,dict(action=yushang_action,revision=yushang_now['revision'],**yushang_fields),yushang_csrf=yushang_now['csrf'])
        def yushang_pair(yushang_key):
            yushang_item=next(yushang_row for yushang_row in yushang_state()['sources'] if yushang_row['id']==yushang_key)
            return yushang_item['enabled'],yushang_item['customer_shared']
        yushang_do('source.toggle',id='sina',enabled=False)
        yushang_do('source.share',id='cninfo',shared=False,confirm=True)
        yushang_do('source.toggle',400,id='nbs',enabled=1)
        yushang_do('source.presets',400,kind='channel',confirm=False)
        yushang_do('source.presets',400,kind='file',confirm=True)
        yushang_do('source.save',name='仅供自己',url='https://example.org/feed.xml',enabled=False)
        self.assertEqual(yushang_pair('sina'),(False,False));self.assertEqual(yushang_pair('cninfo'),(True,False))
        yushang_first.stdin.close();self.assertEqual(yushang_first.wait(18),0)
        yushang_again=self.yushang_launch();self.yushang_port=self.yushang_event(yushang_again,'paused')['port']
        self.assertEqual(yushang_pair('sina'),(False,False));self.assertEqual(yushang_pair('cninfo'),(True,False))
        yushang_do('source.toggle',id='sina',enabled=True)
        self.assertEqual(yushang_pair('sina'),(True,False))
        yushang_do('source.presets',kind='channel',confirm=True);yushang_do('source.presets',kind='rss',confirm=True)
        yushang_rows=yushang_state()['sources']
        self.assertEqual(len(yushang_rows),13);self.assertEqual(sum(yushang_i['customer_shared'] for yushang_i in yushang_rows),12)
        self.assertTrue(all(yushang_i['enabled']==yushang_i['customer_shared']==yushang_i['builtin'] for yushang_i in yushang_rows))
        self.assertTrue(yushang_state()['paused']);self.assertFalse(self.yushang_call('/admin/api/merchant')['workspace']['running'])

    def test_yushang_pending_blocks(self):
        yushang_root=self.yushang_base/'state';yushang_root.mkdir(mode=0o700);yushang_versions=yushang_root/'releases';yushang_versions.mkdir(mode=0o700)
        (yushang_versions/'pending.json').write_text('{}')
        yushang_a=self.yushang_launch();self.assertEqual(self.yushang_event(yushang_a,'error')['code'],'data');self.assertFalse((yushang_root/'news.sqlite3').exists())


if __name__=='__main__':
    unittest.main(verbosity=2)
