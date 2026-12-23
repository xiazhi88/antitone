"""Local-only Antitone control plane. No accounts or remote management endpoints."""
from __future__ import annotations

import hashlib
from dataclasses import replace
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from collections import deque
from contextlib import closing, contextmanager
from datetime import datetime, timezone, timedelta
from pathlib import Path
from urllib.parse import urlsplit, parse_qs, urlencode

from yushang_access import yushang_bearer, yushang_endpoint_allowed, yushang_key_list, yushang_key_action
from yushang_merchant import YushangMerchantError
import yushang_manager as manager
from yushang_ai import YushangAI
from yushang_china import YUSHANG_CHANNELS
from yushang_packs import yushang_pack_plan, yushang_read_pack, yushang_pack_source, YushangPackError
from yushang_data_platform import (yushang_parse_source, yushang_mapping, YushangMappingError,
    yushang_save_run, yushang_read_runs, yushang_statistics, yushang_diagnose)


def _digest(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


# A user-supplied feed with the same title, or a changed provider definition,
# must not inherit the distribution permission of a bundled source.
_YUSHANG_FEED_SET = '4fbea6231247e4d5126e7bb68e179ade0f22d9a11f52b5f79fb5f1daf566ef25'
_YUSHANG_CHANNEL_SET = '6ce2f54fbf61a95458bf9e5b8400be658f43702efca2d9427432b0d10ddb7ffd'


def _yushang_rss_id(yushang_name, yushang_url):
    return 's-'+_digest(['rss',None,yushang_name,yushang_url])[:24]


def _yushang_preset_rows(yushang_document):
    if _digest(yushang_document) != _YUSHANG_FEED_SET or _digest(YUSHANG_CHANNELS) != _YUSHANG_CHANNEL_SET:
        return {}
    yushang_rows = {}
    for yushang_feed in yushang_document['sources']:
        yushang_id = _yushang_rss_id(yushang_feed['name'], yushang_feed['url'])
        yushang_rows[yushang_id] = dict(yushang_feed, id=yushang_id, kind='rss', pack_id=None, adapter='rss', mapping=None)
    for yushang_id, yushang_channel in YUSHANG_CHANNELS.items():
        yushang_rows[yushang_id] = dict(yushang_channel, id=yushang_id, kind='channel', pack_id=None, adapter='rss', mapping=None)
    return yushang_rows


def yushang_seed_presets(yushang_root, yushang_document, yushang_initial):
    """Called only as part of creating a new default feeds file, under the database admission lock."""
    yushang_presets = _yushang_preset_rows(yushang_document)
    if not yushang_presets or any(os.path.lexists(yushang_root/yushang_file) for yushang_file in (
            'instance.json', 'schedule.json', 'merchant-mode.json', 'merchant-workspace', 'channels.json', 'feeds.json')):
        return
    _, _, yushang_config, yushang_explicit, yushang_seed = yushang_cli_feed_seed(yushang_initial)
    if yushang_explicit or yushang_config['sources'] != yushang_document['sources']:
        return
    yushang_grants = {yushang_id:YushangAdmin._yushang_binding(yushang_row)
                      for yushang_id,yushang_row in yushang_presets.items()}
    # No grants unless the source set was written first. Missing permissions are never repaired on restart.
    manager._yushang_write(yushang_root/'instance.json', dict(seed=yushang_seed, config=yushang_config, channels=list(YUSHANG_CHANNELS)))
    manager._yushang_write(yushang_root/'schedule.json', dict(customer_sharing=yushang_grants))


def yushang_cli_feed_seed(yushang_initial):
    yushang_files = {yushang_source.yushang_name:yushang_source for yushang_source in yushang_initial
                     if yushang_source.yushang_file is not None}
    yushang_remote = {yushang_source.yushang_name:yushang_source for yushang_source in yushang_initial
                      if not yushang_source.channel_id and not yushang_source.yushang_file}
    yushang_seed = {'sources':[{'name':yushang_source.yushang_name,'url':yushang_source.yushang_url}
                               for yushang_source in yushang_remote.values()], 'packs':{}}
    yushang_channels = [yushang_source.channel_id for yushang_source in yushang_initial if yushang_source.channel_id]
    return yushang_files, yushang_remote, yushang_seed, yushang_channels, _digest([yushang_seed,yushang_channels,sorted(yushang_files)])


def yushang_cli_saved_feeds(yushang_root, yushang_seed_id):
    yushang_saved = manager._yushang_read(yushang_root/'instance.json',None)
    if yushang_saved is None:
        return None
    if not isinstance(yushang_saved,dict) or yushang_saved.get('seed') != yushang_seed_id:
        raise ValueError('启动配置与后台保存的来源不匹配。请沿用原配置或指定新的 --db，避免覆盖已有来源。')
    if not isinstance(yushang_saved.get('config'),dict) or not isinstance(yushang_saved.get('channels'),list):
        raise ValueError('后台保存的来源配置无效，请从备份恢复后重试。')
    return yushang_saved['config'], yushang_saved['channels']


def _iso():
    return datetime.now(timezone.utc).isoformat(timespec='microseconds').replace('+00:00','Z')


def _public_source(name, url, category=''):
    try:
        row=yushang_pack_source({'name':name,'url':url,'category':category})
        manager._yushang_source({'name':name,'url':url})
        return row
    except (ValueError,TypeError,AttributeError) as exc:
        raise ValueError('请使用有效名称和公开 HTTPS 订阅地址，勿带账号、密钥、私网地址或查询参数') from exc


class YushangAdmin:
    def __init__(self, server, hub, initial=(), root=None, health_keys=None, start_paused=False):
        self.server=server
        self.hub=hub
        self.db=server.yushang_db_path
        self.managed=root is not None
        self.root=root if self.managed else manager._yushang_storage(self.db.parent/('.'+self.db.name+'-admin'))
        self.health_keys=health_keys if health_keys is not None else {}
        self.csrf=secrets.token_hex(32)
        self.started=_iso()
        self.lock=threading.RLock()
        with closing(hub.yushang_db(self.db,yushang_read_only=True)) as conn:
            self.logs=deque(yushang_read_runs(conn),maxlen=120)
        self.workers={}
        self.busy=set()
        self.last_start={}
        self.poll_override=set()
        self.probe_gate=threading.BoundedSemaphore(1)
        self.next_probe=0.0
        self.last_backup=0.0
        self.files,self.initial,self.seed,self.seed_channels,self.seed_id=yushang_cli_feed_seed(initial)
        self.options=manager._yushang_read(self.root/'schedule.json',{})
        # A pause is scoped to this run. Older schedule.json files also included 'paused'.
        self.options.pop('paused', None)
        self.paused = bool(start_paused or self.options.get('start_paused') is True)
        self.config,self.channels=self._load()
        try:
            self.yushang_presets = _yushang_preset_rows(json.loads(Path(__file__).with_name('default-feeds.json').read_bytes()))
        except (OSError, ValueError):
            self.yushang_presets = {}
        from yushang_updates import YushangUpdates, YUSHANG_VERSION
        from yushang_supervisor import yushang_ready
        from yushang_supervisor import yushang_trial, yushang_managed
        trial = yushang_trial(self.db)
        self.yushang_workspace = None
        if not trial and not self.managed and server.yushang_merchant is None:
            from yushang_workspace import YushangWorkspace
            self.yushang_workspace = YushangWorkspace(self)
        self.ai=YushangAI(self.db,server.yushang_stop,self._on_result,restore_keys=not trial)
        from yushang_briefing import YushangBriefing
        from yushang_close import YushangClose
        self.yushang_close = YushangClose(self.db, server.yushang_stop,
            lambda: trial or self.paused or server.yushang_upgrading.is_set() or server.yushang_stop.is_set())
        self.briefing=YushangBriefing(self.db,self.ai,server.yushang_stop,yushang_deep=not trial)
        from yushang_push import YushangPush
        self.push=YushangPush(self.db,hub,server.yushang_stop,restore_keys=not trial)
        self.updates=YushangUpdates(self)
        # No worker, billing, HTTP serving or public release before the migration/probe gate.
        if not self.managed or trial or yushang_managed(self.db):
            self._entries()
            if self.updates.blocked and (trial or yushang_managed(self.db)):
                raise ValueError('新版本无法验证现有放行记录')
            if not self.updates._probe():raise ValueError('采集端数据库未通过启动检查')
            yushang_ready(self.db,YUSHANG_VERSION,server.server_port)
        self._sync()
        if not trial:
            self.yushang_close.start()
        self.ai.start()
        self.briefing.start()
        self.push.start()
        self.updates.start()
        if self.yushang_workspace is not None:
            self.yushang_workspace.restore()

    def _load(self):
        if self.managed:
            return manager._yushang_settings(self.root)[0],manager._channel_list(self.root)
        # Explicit CLI files remain immutable. A changed invocation must not silently
        # overwrite changes made in the UI or start fetching an unexpected URL.
        return yushang_cli_saved_feeds(self.root,self.seed_id) or (self.seed,self.seed_channels)

    @staticmethod
    def _yushang_shareable(yushang_row):
        return yushang_row['enabled'] is True and yushang_row['kind'] in ('rss','pack','channel')

    @staticmethod
    def _yushang_binding(yushang_row):
        # Source IDs include provider/URL/name (or a built-in adapter ID).
        # Never inherit a grant via an imported pack, copied options or changed mapping.
        return _digest([yushang_row[k] for k in ('id','kind','name','pack_id','adapter','mapping')])

    def yushang_shared_keys(self):
        with self.lock:
            yushang_grants=self.options.get('customer_sharing',{})
            if self.yushang_workspace is None or not isinstance(yushang_grants,dict):return frozenset()
            return frozenset(yushang_row['id'] for yushang_row,_ in self._entries()
                if self._yushang_shareable(yushang_row) and yushang_grants.get(yushang_row['id'])==self._yushang_binding(yushang_row))

    def _yushang_preset(self,yushang_row):
        yushang_original=self.yushang_presets.get(yushang_row['id'])
        return bool(yushang_original and self._yushang_binding(yushang_original)==self._yushang_binding(yushang_row))

    def _save(self,config,channels,options):
        old=self.options
        if 'customer_sharing' in old:
            # Reconcile the previous grant set against the future source list before
            # writing either file. Never implicitly re-enable after removal or disable.
            yushang_previous=self.config,self.channels,self.options
            try:
                self.config,self.channels,self.options=config,channels,options
                yushang_keep=self.yushang_shared_keys()
            finally:
                self.config,self.channels,self.options=yushang_previous
            options=dict(options,customer_sharing={k:old['customer_sharing'][k] for k in yushang_keep if k in old['customer_sharing']})
        if options!=old:manager._yushang_write(self.root/'schedule.json',options)
        try:
            if self.managed:
                if config!=self.config:
                    manager._yushang_write(self.root/'feeds.json',manager._yushang_validate_config(config))
                elif channels!=self.channels:
                    manager._yushang_write(self.root/'channels.json',channels)
            elif config!=self.config or channels!=self.channels:
                manager._yushang_write(self.root/'instance.json',{'seed':self.seed_id,'config':config,'channels':channels})
        except Exception:
            if options!=old:manager._yushang_write(self.root/'schedule.json',old)
            raise
        self.config,self.channels,self.options=config,channels,options
        self._sync()

    def _entries(self):
        rows=[]
        def add(kind,source,enabled=True,key=None,pack_id=None,category=''):
            name=source.yushang_name
            ident=key or 's-'+_digest([kind,pack_id,name,source.yushang_url])[:24]
            opts=self.options.get(ident,{})
            adapter=opts.get('adapter','json' if source.mapping is not None else 'rss')
            mapping=opts.get('mapping',source.mapping) if adapter=='json' else None
            lang=opts.get('lang',source.lang)
            source=replace(source,source_key=ident,mapping=mapping,lang=lang)
            minimum=source.yushang_poll_seconds if kind=='channel' else min(60,source.yushang_poll_seconds)
            interval=opts.get('poll_seconds',source.yushang_poll_seconds)
            url=source.yushang_url or ''
            if kind!='channel' and '?' in url and not url.endswith('?sc_lang=en'):
                url=url.split('?',1)[0]+'?…'
            rows.append(({'id':ident,'kind':kind,'adapter':adapter,'mapping':mapping,'lang':lang,'name':name,'url':url,'enabled':enabled if kind=='channel' else opts.get('enabled',enabled),
                          'min_seconds':minimum,'poll_seconds':interval,'pack_id':pack_id,'category':opts.get('category',category)},source))
        for entry in self.config['sources']:
            name,url=entry['name'],entry['url']
            pid=entry.get('pack_id')
            raw=self.initial.get(name)
            if raw is None or raw.yushang_url!=url or pid:
                raw=self.hub.YushangSource(name,url,None,'',300,manager._yushang_feed_url,
                    yushang_pack_source=bool(pid or self.options.get('safe:'+_digest([name,url])) or not self.managed))
            add('pack' if pid else 'rss',raw,pack_id=pid,category=entry.get('category',''))
        for s in self.files.values():add('file',s)
        for s in self.hub.channel_sources(list(YUSHANG_CHANNELS)):
            if s.yushang_name not in self.initial and s.yushang_name not in self.files:
                add('channel',s,s.channel_id in self.channels,s.channel_id)
        return rows

    def _revision(self):
        return _digest([self.config,self.channels,self.options,self.paused])

    def sync_managed(self):
        with self.lock:
            latest,channels=self._load()
            if latest!=self.config or channels!=self.channels:
                self.config,self.channels=latest,channels
                self._sync()

    def _sync(self):
        # An edited/paused source gets a new generation; an in-flight old
        # response must never be committed under its replacement's identity.
        desired={row['id']:(row,source) for row,source in self._entries() if row['enabled']}
        if self.paused:
            desired={}
            self.poll_override.clear()
        for key,(row,source,wake) in list(self.workers.items()):
            if desired.get(key)!=(row,source):
                del self.workers[key]
                wake.set()
        with self.server.yushang_lock:
            names={row['name'] for row,_ in self._entries() if row['enabled']}
            self.server.yushang_source_names=names
            for name in set(self.server.yushang_status)-names:self.server.yushang_status.pop(name,None)
            for name in names:self.server.yushang_status.setdefault(name,{'status':'pending'})
            self.health_keys.clear()
            self.health_keys.update({e['name']:manager._yushang_health_key(self.config,e) for e in self.config['sources'] if e.get('pack_id')})
        for key,(row,source) in desired.items():
            if key in self.workers:continue
            wake=threading.Event()
            self.workers[key]=(row,source,wake)
            threading.Thread(target=self._run,args=(key,row,source,wake),daemon=True).start()

    def _run(self,key,row,source,wake):
        server=self.server
        name=row['name']
        def valid():
            return not server.yushang_stop.is_set() and self.workers.get(key,(None,None,None))[2] is wake
        @contextmanager
        def commit():
            with self.lock:
                if not valid():yield False
                elif server.yushang_commit_guard:
                    with server.yushang_commit_guard() as ok:yield ok
                else:yield True
        while not server.yushang_stop.is_set():
            with self.lock:
                if not valid():return
                now=time.monotonic()
                wait=self.last_start.get(key,-1e10)+(row['min_seconds'] if key in self.poll_override else row['poll_seconds'])-now
                if key in self.busy or server.yushang_upgrading.is_set():wait=0.25
                if wait<=0:
                    self.busy.add(key);self.poll_override.discard(key);self.last_start[key]=now
                wake.clear()
            if wait>0:
                wake.wait(min(wait,2));continue
            try:
                yushang_options={'yushang_merchant':True} if server.yushang_merchant is not None else {}
                if self.yushang_workspace is not None:yushang_options['yushang_notify']=self.yushang_workspace.notify
                result=self.hub._yushang_read_source(self.db,source,commit,**yushang_options)
            finally:
                with self.lock:self.busy.discard(key)
            with self.lock:
                if result is None or not valid():return
                at=_iso();result['last_checked']=at
                with server.yushang_lock:
                    prev=server.yushang_status.get(name,{})
                    if result['status']=='ok':result['last_success']=at
                    else:
                        for k in ('last_success','latest_article'):
                            if k in prev:result[k]=prev[k]
                    server.yushang_status[name]=result
                    if server.yushang_health_update:server.yushang_health_update(server.yushang_status)
                event={'at':at,'source':name,'duration_ms':round((time.monotonic()-now)*1000),**result}
                self.logs.appendleft(event)
            try:
                with closing(self.hub.yushang_db(self.db)) as conn,conn:
                    yushang_save_run(conn,key,name,event)
            except sqlite3.Error as err:
                # Logging must never kill a healthy worker or leak request details.
                self.hub._YUSHANG_LOG.warning('run log failed: %s',type(err).__name__)

    def _on_result(self,news_id,result):
        with closing(self.hub.yushang_db(self.db)) as conn,conn:
            conn.execute('BEGIN IMMEDIATE')
            row=conn.execute('''SELECT n.*,t.ticker,s.yushang_id AS story_id,s.yushang_title AS story_title,a.result AS ai_json
                FROM yushang_news n JOIN yushang_story_members m ON m.yushang_news_seq=n.yushang_seq
                JOIN yushang_news s ON s.yushang_seq=m.yushang_story_seq LEFT JOIN yushang_news_tags t ON t.seq=n.yushang_seq
                JOIN yushang_ai_results a ON a.news_id=n.yushang_id WHERE n.yushang_id=?''',(news_id,)).fetchone()
            if row:
                item=self.hub._yushang_public_item(row,row['story_id'],row['story_title'])
                self.hub.yushang_signal_ingest(conn,item,yushang_merchant=self.server.yushang_merchant is not None)
        if row and self.yushang_workspace is not None:self.yushang_workspace.notify([news_id])

    def state(self):
        now=datetime.now(timezone(timedelta(hours=8)))
        ai=self.ai.state()
        with self.lock,self.server.yushang_lock:
            sources=[]
            for row,_ in self._entries():
                health=self.server.yushang_status.get(row['name'],{}) if row['enabled'] else {'status':'disabled'}
                sources.append({'status':'pending',**row,**health,'busy':row['id'] in self.busy})
            yushang_keys=self.yushang_shared_keys()
            for yushang_row in sources:
                yushang_row['shareable']=self.yushang_workspace is not None and self._yushang_shareable(yushang_row)
                yushang_row['customer_shared']=yushang_row['id'] in yushang_keys
                yushang_row['builtin']=self._yushang_preset(yushang_row)
            result={'csrf':self.csrf,'version':1,'classification_version':1,'mode':'managed' if self.managed else 'standalone',
                'shared_collection':self.yushang_workspace is not None,
                'address':'http://127.0.0.1:'+str(self.server.server_port),'started_at':self.started,'paused':self.paused,
                'merchant_mode':self.server.yushang_merchant is not None,
                'revision':self._revision(),'sources':sources,'logs':list(self.logs),
                'ai':{**{k:ai.get(k) for k in ('enabled','model','pending','failed','done')},
                      'has_key':ai['has_key'] or any(m['has_key'] for m in ai['models']),
                      'legacy_has_key':ai['has_key']},
                'packs':[{'id':k,'name':p['name'],'version':p['version']} for k,p in self.config['packs'].items()]}
        with closing(self.hub.yushang_db(self.db,yushang_read_only=True)) as conn,conn:
            conn.execute('BEGIN')
            result['stats']=yushang_statistics(conn,now)
            for row in sources:yushang_diagnose(conn,row,now)
        result['update_available']=self.updates.available
        return result

    def export(self):
        rows=[]
        with self.lock:
            for row,s in self._entries():
                if row['kind']!='rss' or row['adapter']!='rss':continue
                try:rows.append(_public_source(row['name'],s.yushang_url,row['category']))
                except ValueError:continue
        if not rows:raise ValueError('暂无可导出的公开 HTTPS 订阅。包内、专用、含私密参数和本地来源不导出。')
        data={'schema':'antitone.sources/v1','name':'本机公开订阅','id':'local.export','version':int(time.time()),'sources':rows}
        yushang_read_pack(json.dumps(data,ensure_ascii=False),manager._yushang_url_identity)
        return data

    def probe(self,url,adapter='rss',mapping=None):
        if adapter not in ('rss','json'):raise ValueError('请选择正确的适配器')
        mapping=yushang_mapping(mapping) if adapter=='json' else None
        row=_public_source('试抓',url)
        if not self.probe_gate.acquire(False):raise ValueError('正在试抓，请稍后重试')
        try:
            if time.monotonic()<self.next_probe:raise ValueError('试抓过于频繁，请稍后重试')
            self.next_probe=time.monotonic()+5
            source=self.hub.YushangSource(row['name'],row['url'],None,'',300,yushang_pack_source=True,mapping=mapping)
            data,base=self.hub._yushang_fetch(source)
            rows=[{'title':a.yushang_title[:250],'published_at':self.hub._yushang_iso(a.yushang_epoch)}
                  for a in yushang_parse_source(data,base,mapping) if a.yushang_epoch and a.yushang_title and a.yushang_link]
            rows.sort(key=lambda r:r['published_at'],reverse=True)
            return {'count':len(rows),'latest_article':rows[0]['published_at'] if rows else None,'items':rows[:5]}
        except YushangMappingError as exc:raise ValueError(str(exc)) from exc
        except (OSError,ValueError,RuntimeError) as exc:raise ValueError('试抓失败，请检查地址、可访问性和数据格式') from exc
        finally:self.probe_gate.release()

    def action(self,body):
        action=body.get('action')
        if action=='probe':return self.probe(body.get('url'),body.get('adapter','rss'),body.get('mapping'))
        if action=='backup':
            with self.lock:
                if body.get('revision')!=self._revision():raise ValueError('设置已变化，请刷新')
                if time.monotonic()-self.last_backup<60 and self.last_backup:raise ValueError('请等待一分钟后再备份')
                self.last_backup=time.monotonic()
            name='news-'+datetime.now().strftime('%Y%m%d-%H%M%S')+'-'+secrets.token_hex(3)+'.sqlite3'
            dest=self.root/name
            os.close(manager._yushang_file(dest,os.O_EXCL|os.O_CREAT|os.O_RDWR))
            with closing(self.hub.yushang_db(self.db,yushang_read_only=True)) as src,closing(sqlite3.connect(dest)) as db:
                src.backup(db,pages=256)
                if db.execute('PRAGMA quick_check').fetchone()[0]!='ok':raise RuntimeError('backup check failed')
            return {'name':name}
        with self.lock,manager._yushang_lock(self.root/'cli.lock',0.5) as acquired:
            if not acquired:raise ValueError('另一进程正在修改配置，请稍后重试')
            if self.managed:self.sync_managed()
            revision=self._revision()
            if body.get('revision')!=revision:raise ValueError('来源已发生变化，请刷新后重试')
            cfg,channels,opts=self.config,list(self.channels),dict(self.options)
            entries=dict((r['id'],(r,s)) for r,s in self._entries())
            ident=body.get('id')
            if ident is not None and (not isinstance(ident,str) or ident not in entries):raise ValueError('来源不存在')
            row,src=entries.get(ident,({},None))
            if action=='source.presets':
                yushang_kind=body.get('kind')
                if (self.yushang_workspace is None or yushang_kind not in ('rss','channel') or
                    set(body)!={'action','kind','confirm','revision'} or body.get('confirm') is not True):
                    raise ValueError('请确认启用和共享的内置来源范围')
                yushang_targets=[yushang_item for yushang_item,_ in entries.values()
                                 if yushang_item['kind']==yushang_kind and self._yushang_preset(yushang_item)]
                if not yushang_targets:raise ValueError('没有可启用的内置来源')
                for yushang_item in yushang_targets:
                    yushang_key=yushang_item['id']
                    if yushang_kind=='channel' and yushang_key not in channels:channels.append(yushang_key)
                    if not yushang_item['enabled']:
                        opts[yushang_key]=dict(opts.get(yushang_key,{}),enabled=True)
                # Enable before granting: a failed save never gives access to a disabled source.
                self._save(cfg,channels,opts)
                yushang_share=dict(self.options.get('customer_sharing',{}))
                for yushang_item in yushang_targets:
                    yushang_share[yushang_item['id']]=self._yushang_binding(yushang_item)
                yushang_new=dict(self.options,customer_sharing=yushang_share)
                if yushang_new!=self.options:
                    try:manager._yushang_write(self.root/'schedule.json',yushang_new)
                    except (OSError,manager.YushangManagerError) as yushang_error:
                        raise ValueError('已启用采集，但未能保存客户权限，请刷新后重试') from yushang_error
                    self.options=yushang_new
                return {'ok':True,'revision':self._revision()}
            if action=='source.toggle':
                if (not src or set(body)!={'action','revision','id','enabled'} or type(body.get('enabled')) is not bool):
                    raise ValueError('请指定要启停的来源')
                yushang_enable=body['enabled']
                if row['kind']=='channel':
                    channels=[k for k in channels if k!=ident]+([ident] if yushang_enable else [])
                opts[ident]=dict(opts.get(ident,{}),enabled=yushang_enable)
                self._save(cfg,channels,opts)
                return {'ok':True,'revision':self._revision()}
            if action=='source.share':
                if (self.yushang_workspace is None or not src or not self._yushang_shareable(row) or
                        set(body)!={'action','id','revision','confirm','shared'} or body['confirm'] is not True or
                        type(body['shared']) is not bool):
                    raise ValueError('请确认已启用的来源和客户提供范围')
                yushang_grants=dict(opts.get('customer_sharing',{}))
                if body['shared']:yushang_grants[ident]=self._yushang_binding(row)
                else:yushang_grants.pop(ident,None)
                opts['customer_sharing']=yushang_grants
                # This is a permission change only. Never restart polling or enqueue AI.
                manager._yushang_write(self.root/'schedule.json',opts)
                self.options=opts
                return {'ok':True,'revision':self._revision()}
            if action=='pause' and type(body.get('paused')) is bool:
                self.paused = body['paused']
                self._sync()
                return {'ok':True,'revision':self._revision()}
            elif action=='collect' and src:
                if ident not in self.workers:raise ValueError('请先恢复采集并启用该来源')
                if ident in self.busy:raise ValueError('该来源正在采集')
                wait=self.last_start.get(ident,-1e10)+row['min_seconds']-time.monotonic()
                if wait>0:raise ValueError('来源最短间隔限制，请在 %d 秒后重试'%(int(wait)+1))
                self.poll_override.add(ident);self.workers[ident][2].set()
                return {'ok':True}
            elif action in ('pack.preview','pack.apply'):
                pack,digest=yushang_read_pack(body.get('pack'),manager._yushang_url_identity)
                if pack['id'].startswith('official.'):raise ValueError('该来源包 ID 前缀为系统保留，请使用其他 ID')
                reserved={v['name'] for v in YUSHANG_CHANNELS.values()}|set(self.files)
                if any(r['name'] in reserved for r in pack['sources']):raise ValueError('包含保留来源名称')
                token=_digest([revision,digest,self.csrf]);can=self.paused and not self.busy
                preview,cfg=yushang_pack_plan(cfg,pack,digest,token,can,32,manager._yushang_url_identity)
                if action=='pack.preview':return {'preview':preview}
                if not can:raise ValueError('请先暂停采集并等待当前请求结束，然后重新预览')
                if not preview['can_apply'] or body.get('preview_revision')!=token:raise ValueError('存在冲突或预览已过期，请重新预览')
            elif action=='source.remove' and row.get('kind')=='rss':
                cfg={**cfg,'sources':[r for r in cfg['sources'] if r['name']!=row['name']]}
                opts.pop(ident,None)
                opts.pop('safe:'+_digest([row['name'],src.yushang_url]),None)
            elif action=='source.save':
                active=body.get('enabled',True);freq=body.get('poll_seconds',row.get('poll_seconds',300))
                if type(active) is not bool or type(freq) is not int or not row.get('min_seconds',60)<=freq<=86400:
                    raise ValueError('启用状态或采集间隔无效，请检查来源的最短间隔')
                kind=row.get('kind','rss')
                if kind=='channel':
                    channels=[k for k in channels if k!=ident]+([ident] if active else [])
                if kind=='rss':
                    name=body.get('name',row.get('name'));url=body.get('url',row.get('url'));category=body.get('category',row.get('category',''))
                    if not isinstance(category,str) or len(category)>40 or (category and not category.isprintable()):raise ValueError('分类不能超过40字')
                    if not src or (name,url)!=(row['name'],row['url']):
                        new=_public_source(name,url,category);name,url=new['name'],new['url']
                        if name in self.files:raise ValueError('来源名称重复')
                        rest=[r for r in cfg['sources'] if r['name']!=row.get('name')]
                        if len(rest)>=32 or any(r['name']==name or manager._yushang_url_identity(r['url'])==manager._yushang_url_identity(url) for r in rest):
                            raise ValueError('名称或地址重复，或已达到 32 条订阅上限')
                        cfg={**cfg,'sources':rest+[{'name':name,'url':url}]}
                        if src:
                            opts.pop('safe:'+_digest([row['name'],src.yushang_url]),None)
                        opts.pop(ident,None);ident='s-'+_digest(['rss',None,name,url])[:24]
                        opts['safe:'+_digest([name,url])]=True
                opts[ident]={'poll_seconds':freq,'enabled':active}
                if kind=='rss':
                    adapter=body.get('adapter',row.get('adapter','rss'))
                    lang=body.get('lang',row.get('lang','auto'))
                    if adapter not in ('rss','json') or lang not in ('auto','en','zh'):raise ValueError('适配器或语言无效')
                    opts[ident].update(category=category,adapter=adapter,lang=lang)
                    if adapter=='json':
                        # Applying a JSON mapping must not turn an old privileged address into a new fetch target.
                        _public_source(name,url,category)
                        try:opts[ident]['mapping']=yushang_mapping(body.get('mapping',row.get('mapping')))
                        except YushangMappingError as exc:raise ValueError(str(exc)) from exc
            else:raise ValueError('操作或来源类型无效')
            self._save(cfg,channels,opts)
            return {'ok':True,'revision':self._revision()}

_ASSETS={'/docs':('yushang_api.html','text/html'),'/docs/':('yushang_api.html','text/html'),'/admin':('yushang_admin.html','text/html'),'/admin/':('yushang_admin.html','text/html')}
_ASSETS['/admin/merchant'] = _ASSETS['/admin']
for _name in ('yushang_admin.css','yushang_admin.js','yushang_ai_ui.js','yushang_ai_ui.css','yushang_pool_ui.js','yushang_pool_ui.css',
              'yushang_merchant.js','yushang_merchant.css'):
    _ASSETS['/admin/'+_name]=(_name,'text/css' if _name.endswith('.css') else 'text/javascript')


def _reply(handler,status,body,mime='application/json'):
    data=body if isinstance(body,bytes) else json.dumps(body,allow_nan=False).encode()
    handler.send_response(status)
    for key,value in {'Content-Type':mime+'; charset=utf-8','Content-Length':str(len(data)),
        'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
        'Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer',
        'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"}.items():
        handler.send_header(key,value)
    handler.end_headers()
    handler.wfile.write(data)


def _yushang_merchant_list(yushang_admin, yushang_query, yushang_authority=None):
    try:
        yushang_params = parse_qs(yushang_query, keep_blank_values=True, strict_parsing=True,
                                  max_num_fields=3, errors='strict') if yushang_query else {}
    except ValueError:
        raise YushangMerchantError(400,'invalid_cursor') from None
    if set(yushang_params)-{'after','q','state'} or any(len(yushang_v)!=1 for yushang_v in yushang_params.values()):
        raise YushangMerchantError(400,'invalid_cursor')
    yushang_control = yushang_authority or yushang_admin.server
    yushang_store = yushang_control.yushang_merchant
    if yushang_store is None:
        yushang_workspace = getattr(yushang_admin,'yushang_workspace',None)
        return {'enabled':False,'csrf':yushang_admin.csrf,
                'workspace':yushang_workspace.info() if yushang_workspace is not None else None}
    yushang_result = yushang_store.yushang_state(yushang_params.get('after',[''])[0],
        yushang_params.get('q',[''])[0], yushang_params.get('state',['all'])[0])
    if yushang_authority is not None:
        yushang_result.update(shared_collection=True,shared_count=len(yushang_admin.yushang_shared_keys()))
    return {**yushang_result,'csrf':yushang_authority.csrf if yushang_authority else yushang_admin.csrf,
            'gateway_port':yushang_control.yushang_gateway,'manage_port':yushang_control.yushang_manage_port}


def yushang_merchant_automation_http(yushang_handler):
    # Dedicated listener: it dispatches neither browser pages nor general admin APIs.
    if yushang_handler.path!='/admin/api/merchant/entitlements' or yushang_handler.command!='POST':
        return _reply(yushang_handler,404,{'error':'unknown_path'})
    yushang_headers=yushang_handler.headers
    yushang_hosts=yushang_headers.get_all('Host',[])
    if (len(yushang_hosts)!=1 or not yushang_endpoint_allowed(yushang_handler.client_address[0],yushang_handler.connection.getsockname()[0],
        yushang_hosts[0],yushang_handler.server.server_port,False) or
        any(yushang_name in yushang_headers for yushang_name in ('Origin','Sec-Fetch-Site','X-Antitone-CSRF','X-API-Key'))):
        return _reply(yushang_handler,403,{'error':'invalid_management_endpoint'})
    yushang_control=yushang_handler.server.yushang_control
    if not yushang_control.yushang_gateway_ready.is_set():
        return _reply(yushang_handler,503,{'error':'gateway_unavailable'})
    yushang_store=yushang_control.yushang_merchant
    with yushang_control.yushang_write_lock:
        if yushang_control.yushang_upgrading.is_set():
            return _reply(yushang_handler,503,{'error':'upgrading'})
        yushang_control.yushang_writers+=1
    try:
        if not yushang_store.yushang_manage_allowed(yushang_bearer(yushang_headers,'ata_')):
            yushang_store.yushang_gate('automation_invalid',60)
            return _reply(yushang_handler,401,{'error':'invalid_management_credential'})
        yushang_store.yushang_gate('automation',120)
        from yushang_collector import yushang_merchant_body
        yushang_body=yushang_merchant_body(yushang_handler)
        return _reply(yushang_handler,200,yushang_store.yushang_manage(yushang_body,'automation'))
    except YushangMerchantError as yushang_exc:
        return _reply(yushang_handler,yushang_exc.status,yushang_exc.body)
    except (ValueError,TypeError,RecursionError):
        return _reply(yushang_handler,400,{'error':'invalid_request'})
    except (OSError,RuntimeError,sqlite3.Error):
        return _reply(yushang_handler,503,{'error':'storage_unavailable'})
    finally:
        with yushang_control.yushang_write_lock:
            yushang_control.yushang_writers-=1


def yushang_admin_http(handler):
    """No CORS or ambient authentication on the control plane. Browser writes require exact Origin and nonce."""
    admin=getattr(handler.server,'admin',None)
    if admin is None:return _reply(handler,404,{'error':'管理后台未启动'})
    h=handler.headers
    if not handler._valid_local_host() or handler.client_address[0]!='127.0.0.1':
        return _reply(handler,403,{'error':'仅限本机访问'})
    target=urlsplit(handler.path);path=target.path
    origin='http://'+h['Host'].lower()
    if h.get_all('Origin',[]) not in ([],[origin]):return _reply(handler,403,{'error':'禁止跨来源访问'})
    if handler.command=='GET' and path in _ASSETS:
        name,mime=_ASSETS[path];asset=Path(__file__).with_name(name)
        if not asset.is_file() or asset.is_symlink():return _reply(handler,404,{'error':'缺少管理页资源'})
        yushang_bytes=asset.read_bytes()
        if name=='yushang_api.html':
            yushang_bytes=yushang_bytes.replace(b'http://127.0.0.1:8101',origin.encode('ascii'))
        return _reply(handler,200,yushang_bytes,mime)
    if h.get_all('Sec-Fetch-Site',[]) not in ([],['same-origin']):
        return _reply(handler,403,{'error':'请在管理页中操作'})
    # Resolve a fixed path for each request, not a process-wide mode or a cookie:
    # personal and merchant tabs may run simultaneously, including stale tabs.
    yushang_child=path.startswith('/admin/merchant/api/')
    if yushang_child:
        path='/admin/api/'+path[len('/admin/merchant/api/'):]
        if getattr(admin,'yushang_workspace',None) is None or path in ('/admin/api/keys','/admin/api/merchant/workspace'):
            return _reply(handler,404,{'error':'workspace_disabled'})
        if 'X-API-Key' in h or 'Authorization' in h:
            return _reply(handler,403,{'error':'invalid_admin_origin_or_csrf'})
    try:
        yushang_payload=None
        yushang_nonce=''
        if handler.command=='POST':
            if target.query or path not in _YUSHANG_WRITES:
                return _reply(handler,404,{'error':'unknown_path'})
            # Legacy personal update callers also send a data key. Ignore that
            # header there; it never grants access or replaces local Origin + CSRF.
            if (h.get_all('Origin',[])!=[origin] or len(h.get_all('X-Antitone-CSRF',[]))!=1 or
                    not 1<=len(h['X-Antitone-CSRF'])<=128 or 'Authorization' in h or
                    ('X-API-Key' in h and (path!='/admin/api/updates' or admin.server.yushang_merchant is not None))):
                return _reply(handler,403,{'error':'invalid_admin_origin_or_csrf'})
            yushang_nonce=h['X-Antitone-CSRF']
            if not yushang_child and not secrets.compare_digest(yushang_nonce.encode(),admin.csrf.encode()):
                return _reply(handler,403,{'error':'invalid_admin_origin_or_csrf'})
            if path in ('/admin/api/merchant','/admin/api/merchant/workspace'):
                from yushang_collector import yushang_merchant_body
                yushang_payload=yushang_merchant_body(handler)
            else:
                if (len(h.get_all('Content-Type',[]))!=1 or h.get_content_type()!='application/json' or
                        'Transfer-Encoding' in h or len(h.get_all('Content-Length',[]))!=1 or
                        not h['Content-Length'].isascii() or not h['Content-Length'].isdigit() or
                        len(h['Content-Length'])>6 or not 1<=int(h['Content-Length'])<=400000):
                    return _reply(handler,400,{'error':'请提交有效的 JSON 请求'})
                yushang_length=int(h['Content-Length'])
                yushang_raw=handler.rfile.read(yushang_length)
                if len(yushang_raw)!=yushang_length:raise ValueError('incomplete body')
                yushang_payload=manager._yushang_decode(yushang_raw,400000)
        elif handler.command!='GET':
            return _reply(handler,404,{'error':'unknown_path'})
        yushang_request=dict(method=handler.command,path=path,query=target.query,nonce=yushang_nonce,body=yushang_payload)
        if 'X-Antitone-Revision' in h:
            if (yushang_child or handler.command!='GET' or path!='/admin/api/briefing'
                    or len(h.get_all('X-Antitone-Revision',[]))!=1):
                return _reply(handler,403,{'error':'invalid_revision_scope'})
            yushang_request['yushang_challenge']=h['X-Antitone-Revision']
        if yushang_child:
            yushang_result=admin.yushang_workspace.request(yushang_request)
        else:
            yushang_result=yushang_admin_api(admin,**yushang_request)
    except YushangMerchantError as yushang_exc:
        return _reply(handler,yushang_exc.status,yushang_exc.body)
    except (manager.YushangManagerError,ValueError,TypeError,RecursionError):
        return _reply(handler,400,{'error':'invalid_request'})
    return _reply(handler,*yushang_result)


_YUSHANG_WRITES=frozenset('/admin/api/'+yushang_name for yushang_name in
    ('action','ai','keys','briefing','push','updates','merchant','merchant/workspace'))


def yushang_admin_api(admin, *, method, path, query, nonce, body, yushang_authority=None, yushang_challenge=None):
    """Transport-independent local API. The owning collector alone checks its write nonce."""
    try:
        yushang_control=yushang_authority or getattr(admin,'server',None)
        if yushang_control is None and path in ('/admin/api/keys','/admin/api/merchant','/admin/api/merchant/workspace'):
            return 404,{'error':'workspace_disabled'}
        yushang_csrf=yushang_authority.csrf if yushang_authority else admin.csrf
        if path=='/admin/api/keys' and yushang_control.yushang_merchant is not None:
            return 404,{'error':'personal_keys_disabled_in_merchant_mode'}
        if method=='GET':
            if path=='/admin/api/merchant':return 200,_yushang_merchant_list(admin,query,yushang_authority)
            elif path=='/admin/api/state':
                result=admin.state()
                if yushang_authority:result.update(csrf=yushang_csrf,merchant_mode=True)
            elif path=='/admin/api/ai':result=admin.ai.state()
            elif path=='/admin/api/keys' and not query:
                result=dict(items=yushang_key_list(admin.db),lan=admin.server.lan,port=admin.server.server_port)
            elif path=='/admin/api/briefing' and yushang_challenge is not None:
                yushang_match=re.fullmatch(r'revision=postmarket&date=([0-9]{4}-[0-9]{2}-[0-9]{2})',query)
                if (not yushang_match or yushang_authority is not None or yushang_control is None
                        or yushang_control.yushang_merchant is not None):
                    return 403,{'error':'invalid_revision_scope'}
                result=admin.briefing.yushang_revision_token(yushang_match[1],yushang_challenge)
            elif path=='/admin/api/briefing' and not query:
                result=admin.briefing.state()
                if hasattr(admin, 'yushang_close'):
                    from yushang_close import yushang_close_request
                    yushang_close_view = yushang_close_request(admin.db, '')
                    result['market_close'] = {k: yushang_close_view.get(k) for k in
                        ('trade_date', 'status', 'collected_at', 'revision', 'issues', 'sector_basis')}
                    result['market_close'].update(busy=admin.yushang_close.busy, paused=admin.paused)
            elif path=='/admin/api/updates' and not query:result=admin.updates.state()
            elif path=='/admin/api/push' and not query:result=admin.push.state()
            elif path=='/admin/api/calendar':
                from yushang_calendar import yushang_calendar_request
                result=yushang_calendar_request(query)
            elif path=='/admin/api/quotes':
                from yushang_markets import yushang_market_request
                result=yushang_market_request('/v1/quotes',query)
            elif path.startswith('/admin/api/stories/') and not query:
                yushang_match=admin.hub._YUSHANG_STORY_PATH.fullmatch('/v1/stories/'+path.rsplit('/',1)[-1])
                if not yushang_match:return (400,{'error':'无效事件'})
                result=admin.hub.yushang_story(admin.db,yushang_match[1])
                if result is None:return (404,{'error':'事件不存在'})
            elif path=='/admin/api/taxonomy' and not query:
                from yushang_ai import _YUSHANG_LABELS, _YUSHANG_EVENTS
                result={'labels':_YUSHANG_LABELS,'event_types':sorted(_YUSHANG_EVENTS)}
            elif path=='/admin/api/news':result=admin.hub.yushang_news(admin.db,query,admin=True)
            elif path=='/admin/api/export':result=admin.export()
            else:return (404,{'error':'未知管理地址'})
        elif method=='POST' and path in _YUSHANG_WRITES and not query:
            if not secrets.compare_digest(nonce.encode(),yushang_csrf.encode()):
                return 403,{'error':'invalid_admin_origin_or_csrf'}
            if path=='/admin/api/merchant/workspace':
                yushang_workspace=getattr(admin,'yushang_workspace',None)
                if yushang_workspace is None or yushang_control.yushang_merchant is not None:
                    return 404,{'error':'workspace_disabled'}
                if (set(body)!={'action','confirm'} or body['confirm'] is not True or body['action'] not in ('enter','disable')):
                    return 400,{'error':'invalid_request'}
                return 200,(yushang_workspace.enter() if body['action']=='enter' else yushang_workspace.disable())
            if path=='/admin/api/merchant':
                yushang_store=yushang_control.yushang_merchant
                if yushang_store is None:return 404,{'error':'merchant_disabled'}
                yushang_store.yushang_gate('local',120)
                return 200,yushang_store.yushang_manage(body,'local')
            if not isinstance(body,dict) or not isinstance(body.get('action'),str):raise ValueError('请选择正确的操作')
            if path.endswith('/keys'):result=yushang_key_action(admin.db,body)
            elif path.endswith('/briefing'):
                if body['action']=='revise' and (yushang_authority is not None or yushang_control is None
                        or yushang_control.yushang_merchant is not None):
                    return 403,{'error':'invalid_revision_scope'}
                result=admin.briefing.action(body)
            elif path.endswith('/updates'):result=admin.updates.action(body)
            elif path.endswith('/push'):result=admin.push.action(body)
            else:result=admin.ai.action(body) if path.endswith('/ai') else admin.action(body)
        else:return (404,{'error':'未知管理操作'})
        return (200,result)
    except YushangMerchantError as yushang_exc:
        return (yushang_exc.status,yushang_exc.body)
    except YushangPackError:
        return (400,{'error':'请核对信息源包格式、地址和版本，未应用变更'})
    except manager.YushangManagerError:
        return (400,{'error':'配置错误，检查名称重复或数据目录权限'})
    except (ValueError,TypeError,KeyError,UnicodeError,RecursionError) as exc:
        message=str(exc) if type(exc) is ValueError and str(exc)[:1] and '\u4e00'<=str(exc)[0]<='\u9fff' else '请检查输入格式和参数'
        return (400,{'error':message[:240]})
    except (OSError,RuntimeError,sqlite3.Error):
        return (503,{'error':'本次操作失败，请检查数据目录、模型连接或采集端状态'})
