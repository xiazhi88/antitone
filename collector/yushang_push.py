"""One private, local control plane per collector. No network until explicitly enabled/tested."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
import hashlib
import json
import logging
import math
import os
import re
import secrets
import sqlite3
import threading
import time
from urllib.parse import urlencode

import yushang_model_vault as vault
from yushang_delivery import yushang_validate, yushang_deliver

_YUSHANG_CN = timezone(timedelta(hours=8))
_YUSHANG_KINDS = {'premarket':'盘前早报','midday':'午间复盘','postmarket':'盘后晚报',
                  'alert':'重大情报','theme':'题材异动','update':'软件更新','calendar':'重要日历','sentiment':'市场情绪','ops':'采集端运行提醒','test':'通道测试'}
_YUSHANG_TIME = re.compile(r'(?:[01][0-9]|2[0-3]):[0-5][0-9]')
_YUSHANG_LOG = logging.getLogger('antitone.push')


def _yushang_iso(ts):
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec='microseconds').replace('+00:00','Z')


def _yushang_epoch(text):
    return datetime.fromisoformat(text.replace('Z','+00:00')).timestamp()


def _yushang_in_hours(cfg, now):
    h=datetime.fromtimestamp(now,_YUSHANG_CN).strftime('%H:%M')
    a,b=cfg['start'],cfg['end']
    return a<=h<b if a<b else h>=a or h<b


def _yushang_hash(value):
    return hashlib.sha256(value.encode('utf-8')).hexdigest()


def _yushang_plain(text):
    text=re.sub(r'\[来源(\d+)\]\(news:rss-[0-9a-f]{64}\)',r'〔来源\1〕',str(text))
    text=re.sub(r'(?i)https?://\S+|att_[a-f0-9]{64}|(?:sk-|Bearer\s+)[A-Za-z0-9._-]{12,}','[已隐藏]',text)
    return re.sub(r'\\([*#_~|!>=+\-.])',r'\1',text).strip()[:10000]


class YushangPush:
    def __init__(self, path, hub, stop, *, restore_keys=True):
        self.db=path
        self.hub=hub
        self.stop=stop
        self.lock=threading.RLock()
        self.thread=None
        self.busy=False
        self.url=''
        self.env=os.environ.get('ANTITONE_PUSH_WEBHOOK','').strip()
        self.calendar_at=self.scan_at=self.slow_at=self.cleanup_at=0
        self.wake=threading.Event()
        with closing(self._db()) as conn,conn:
            conn.execute('BEGIN IMMEDIATE')
            conn.execute('CREATE TABLE IF NOT EXISTS yushang_push_config(slot INTEGER PRIMARY KEY, doc TEXT NOT NULL)')
            conn.execute('''CREATE TABLE IF NOT EXISTS yushang_push_log(
                id INTEGER PRIMARY KEY AUTOINCREMENT, event TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,
                revision INTEGER NOT NULL, created REAL NOT NULL, updated REAL NOT NULL, due REAL,
                status TEXT NOT NULL, attempts INTEGER NOT NULL, code TEXT NOT NULL, title TEXT, body TEXT)''')
            conn.execute('CREATE INDEX IF NOT EXISTS yushang_push_pending ON yushang_push_log(status,due)')
            conn.execute('CREATE TABLE IF NOT EXISTS yushang_push_gate(id TEXT PRIMARY KEY, at REAL NOT NULL)')
            row=conn.execute('SELECT doc FROM yushang_push_config WHERE slot=1').fetchone()
            self.cfg=json.loads(row[0]) if row else dict(enabled=False,platform='wecom',start='00:00',end='00:00',
                kinds=['premarket','postmarket','alert'],revision=0,ref='',target='',since=0,instance=secrets.token_hex(16))
            conn.execute("UPDATE yushang_push_log SET status='unknown',code='发送中断，未确认送达',due=NULL,updated=? WHERE status='sending'",(time.time(),))
        self.storage='missing'
        if restore_keys:self._restore()
        self.wake.set()

    def _db(self):
        conn=sqlite3.connect(self.db,timeout=4)
        conn.row_factory=sqlite3.Row
        return conn

    def _account(self, ref):
        return _yushang_hash('antitone:push:v1:'+str(self.db.resolve())+':'+ref)

    def _restore(self):
        self.storage='missing'
        ref=self.cfg['ref']
        try:
            if self.env:
                self.storage='env'
                url=self.env
            elif ref:
                self.storage='unavailable'
                url=vault.yushang_load(self._account(ref))
            else:
                url=None
            if url and _yushang_hash(url)==self.cfg['target']:
                self.url=yushang_validate(self.cfg['platform'],url)
                if not self.env:self.storage='saved'
        except (ValueError,vault.YushangVaultError):
            self.url=''
        # Never let a replacement environment URL inherit permission to send to a different group.
        if not self.url:
            self.cfg['enabled']=False

    def start(self):
        with self.lock:
            if self.thread is None:
                self.thread=threading.Thread(target=self._run,daemon=True,name='yushang-mobile')
                self.thread.start()

    def _can_retry(self,row,now):
        return bool(self.url and row['revision']==self.cfg['revision'] and row['status'] in ('unknown','failed')
                    and row['body'] and now-row['created']<86400 and row['attempts']<6 and
                    (row['kind']=='test' or (self.cfg['enabled'] and _yushang_in_hours(self.cfg,now))))

    def state(self):
        with self.lock,closing(self._db()) as conn:
            cfg={k:self.cfg[k] for k in ('enabled','platform','kinds','start','end','revision')}
            cfg.update(has_url=bool(self.url or self.env),storage=self.storage,vault=vault.yushang_backend())
            now=time.time()
            items=[dict(id=r['id'],kind=r['kind'],created_at=_yushang_iso(r['created']),updated_at=_yushang_iso(r['updated']),
                        status=r['status'],attempts=r['attempts'],code=r['code'],next_at=_yushang_iso(r['due']) if r['due'] else None,
                        can_retry=self._can_retry(r,now)) for r in conn.execute('SELECT * FROM yushang_push_log ORDER BY id DESC LIMIT 100')]
            return {'settings':cfg,'items':items}

    def action(self,body):
        with self.lock:
            if body.get('confirm') is not True:raise ValueError('请先确认推送操作')
            if type(body.get('revision')) is not int or body['revision']!=self.cfg['revision']:raise ValueError('设置已变化，请刷新')
            if body.get('action')=='save':return self._save(body)
            if not self.url:raise ValueError('请先保存可用的机器人地址')
            now=time.time()
            with closing(self._db()) as conn,conn:
                conn.execute('BEGIN IMMEDIATE')
                if body.get('action')=='test':
                    if conn.execute("SELECT 1 FROM yushang_push_log WHERE kind='test' AND created>?",(now-10,)).fetchone():
                        raise ValueError('测试间隔至少 10 秒')
                    ident=self._enqueue(conn,'test',secrets.token_hex(16),'这是一条来自采集端的测试消息。',now)
                elif body.get('action')=='retry' and type(body.get('id')) is int and 0<body['id']<2**63:
                    ident=body['id'];row=conn.execute('SELECT * FROM yushang_push_log WHERE id=?',(ident,)).fetchone()
                    if not row or not self._can_retry(row,now):raise ValueError('记录过期、设置已变更或当前不可重试')
                    conn.execute("UPDATE yushang_push_log SET status='queued',code='手动重试',due=?,updated=? WHERE id=?",(now,now,ident))
                else:raise ValueError('无效推送操作')
            self.wake.set()
            return {'ok':True,'id':ident}

    def _save(self,body):
        if self.busy:raise ValueError('有消息正在发送，请待回执后再保存')
        cfg=dict(self.cfg)
        platform=body.get('platform');kinds=body.get('kinds');raw=body.get('url','')
        clear=body.get('clear',False);remember=body.get('remember',False)
        if any(type(v) is not bool for v in (clear,remember,body.get('enabled'))) or not isinstance(raw,str):raise ValueError('无效推送设置')
        if platform not in ('wecom','dingtalk','feishu','custom'):raise ValueError('不支持的推送平台')
        if not isinstance(kinds,list) or len(kinds)>=len(_YUSHANG_KINDS) or any(not isinstance(k,str) or k not in _YUSHANG_KINDS or k=='test' for k in kinds):raise ValueError('无效推送类型')
        if any(not isinstance(body.get(k),str) or not _YUSHANG_TIME.fullmatch(body[k]) for k in ('start','end')):raise ValueError('请使用北京时间 HH:MM')
        raw=raw.strip()
        if self.env and (clear or raw):raise ValueError('地址由服务器环境变量控制')
        if clear and (raw or body['enabled']):raise ValueError('清除地址前请关闭推送')
        if not self.env and not clear and not raw and platform!=cfg['platform'] and cfg['target']:raise ValueError('更换平台请重新填写地址')
        url='' if clear else self.env or raw or self.url
        if url:
            try:url=yushang_validate(platform,url)
            except (TypeError,ValueError):raise ValueError('请检查平台与 HTTPS 地址、域名和必要参数') from None
        if body['enabled'] and (not kinds or not url):raise ValueError('启用前请配置地址并选择推送内容')
        old=cfg['ref'];new='';storage=self.storage
        if self.env:storage='env'
        elif clear:storage='missing';cfg['ref']=''
        elif raw:
            if remember:
                if vault.yushang_backend()=='memory':raise ValueError('不支持系统保存，请使用本次会话或环境变量')
                new=secrets.token_hex(32)
                try:vault.yushang_store(self._account(new),url)
                except vault.YushangVaultError:raise ValueError('保存到系统凭据库失败，原配置未变') from None
            storage='saved' if new else 'session';cfg['ref']=new
        if self.env:cfg['ref']=''
        now=time.time()
        cfg.update(enabled=body['enabled'],platform=platform,kinds=list(dict.fromkeys(kinds)),start=body['start'],end=body['end'],
                   target=_yushang_hash(url) if url else ('' if clear else cfg['target']),revision=cfg['revision']+1,since=now)
        try:
            with closing(self._db()) as conn,conn:
                conn.execute('BEGIN IMMEDIATE')
                conn.execute('INSERT OR REPLACE INTO yushang_push_config VALUES(1,?)',(json.dumps(cfg),))
                conn.execute("UPDATE yushang_push_log SET status='skipped',code='配置已变更',title=NULL,body=NULL,updated=?,due=NULL WHERE status IN ('queued','retry')",(now,))
        except Exception:
            if new:self._forget(new)
            raise
        self.cfg,self.url,self.storage=cfg,url,storage
        if old and old!=cfg['ref']:self._forget(old)
        self.scan_at=self.slow_at=self.calendar_at=self.cleanup_at=0;self.wake.set()
        return {'ok':True}

    def _forget(self,ref):
        try:vault.yushang_forget(self._account(ref))
        except vault.YushangVaultError:_YUSHANG_LOG.warning('旧推送凭据未能清除，配置已解除引用')

    def _enqueue(self,conn,kind,identity,text,now,occurred=None):
        cfg=self.cfg
        if kind!='test' and (not cfg['enabled'] or kind not in cfg['kinds'] or not self.url):return None
        when=now if occurred is None else occurred
        if when<cfg['since'] or when>now:return None
        event=_yushang_hash(cfg['instance']+':'+kind+':'+identity)
        allowed=kind=='test' or (_yushang_in_hours(cfg,now) and _yushang_in_hours(cfg,when))
        status,code=('queued','等待发送') if allowed else ('skipped','不在推送时段')
        title='Antitone · '+_YUSHANG_KINDS[kind]
        body=_yushang_plain(text) if allowed else None
        cur=conn.execute('''INSERT OR IGNORE INTO yushang_push_log
          (event,kind,revision,created,updated,due,status,attempts,code,title,body) VALUES(?,?,?,?,?,?,?,0,?,?,?)''',
          (event,kind,cfg['revision'],now,now,now if allowed else None,status,code,title,body))
        return cur.lastrowid if cur.rowcount else None

    def yushang_release_notice(self, release, collector, desktop):
        with self.lock:
            if not self.cfg['enabled'] or 'update' not in self.cfg['kinds'] or not self.url:
                return
            with closing(self._db()) as conn,conn:
                text=f'发现签名发布批次 {release}：采集端 {collector}，配套桌面 {desktop}。请在采集端「系统 → 版本更新」核对。'
                if self._enqueue(conn,'update',release,text,time.time()):self.wake.set()

    def _dispatch(self,now):
        with self.lock,closing(self._db()) as conn,conn:
            if self.busy or self.stop.is_set() or getattr(self,'yushang_draining',False):return False
            row=conn.execute("SELECT * FROM yushang_push_log WHERE status IN ('queued','retry') AND due<=? ORDER BY due,id LIMIT 1",(now,)).fetchone()
            if not row:return False
            cfg=self.cfg;kind=row['kind'];ident=row['id']
            if not self.url or row['revision']!=cfg['revision'] or now-row['created']>(600 if kind=='test' else 86400) or (kind!='test' and (
                    not cfg['enabled'] or kind not in cfg['kinds'] or not _yushang_in_hours(cfg,now))):
                conn.execute("UPDATE yushang_push_log SET status='skipped',code='消息过期、设置或时段已变',title=NULL,body=NULL,updated=?,due=NULL WHERE id=?",(now,ident));return True
            if not conn.execute("UPDATE yushang_push_log SET status='sending',attempts=attempts+1,code='发送中',updated=?,due=NULL WHERE id=? AND status IN ('queued','retry')",(now,ident)).rowcount:return False
            conn.commit();self.busy=True
        try:
            try:status,code=yushang_deliver(cfg['platform'],self.url,kind,row['title'],row['body'],row['event'])
            except Exception:status,code='unknown','未确认平台接收，请核对群消息'
            done=time.time();due=None
            if status=='retry':
                if row['attempts']>=2 or kind=='test':status='failed'
                else:due=done+(30,120)[row['attempts']]
            if status not in ('sent','retry','failed','unknown'):status,code='unknown','未识别回执'
            with closing(self._db()) as conn,conn:
                conn.execute('''UPDATE yushang_push_log SET status=?,updated=?,due=?,code=?,
                    title=CASE WHEN ? THEN NULL ELSE title END,body=CASE WHEN ? THEN NULL ELSE body END WHERE id=?''',
                    (status,done,due,code,status=='sent',status=='sent',ident))
        finally:
            with self.lock:self.busy=False
        return True

    def _news(self,conn,now,slow):
        cfg=self.cfg
        sentiment=slow and 'sentiment' in cfg['kinds'] and _yushang_in_hours(cfg,now)
        theme=slow and 'theme' in cfg['kinds'] and _yushang_in_hours(cfg,now)
        if 'alert' not in cfg['kinds'] and not (sentiment or theme):return
        themes={}
        floor=now-(21600 if sentiment else 14400 if theme else 600)
        alerts=[]
        rows=conn.execute(self.hub._YUSHANG_JOIN+''' WHERE n.yushang_published_at>=? AND n.yushang_published_at<=?
            AND a.at IS NOT NULL AND p.source_key!='' AND j.yushang_task IS NOT 'backfill'
            ORDER BY n.yushang_published_at DESC LIMIT 4000''',(_yushang_iso(floor),_yushang_iso(now)))
        bull=bear=0.;samples=0
        from yushang_briefing import _yushang_public_url
        for row in rows:
            try:
                if not _yushang_public_url(row['yushang_source_url']):continue
                file_id='s-'+_yushang_hash(json.dumps(['file',None,row['yushang_source_name'],None],separators=(',',':')))[:24]
                if row['push_source']==file_id:continue
                item=self.hub._yushang_public_item(row,row['yushang_story_id'],row['yushang_story_title'])
                if not item['radar_eligible']:continue
                at=_yushang_epoch(item['published_at']);marked=_yushang_epoch(row['annotated_at'])
                if 'alert' in cfg['kinds'] and item.get('importance')==5 and now-600<=at<=now and marked>=cfg['since']:
                    title=item.get('title_zh') or item['title']
                    alerts.append((item.get('story_id') or item['id'],
                        title+'\n'+item['source']['name']+' · '+datetime.fromtimestamp(at,_YUSHANG_CN).strftime('%m-%d %H:%M')+' 北京时间',marked))
                value=item.get('sentiment')
                if theme and now-14400<=at<=now and type(value) in (int,float) and -1<=value<=1:
                    for code in item.get('theme_codes') or []:
                        window=0 if at>now-7200 else 1
                        bucket=themes.setdefault(code, [{},{}])[window]
                        bucket.setdefault(item.get('story_id') or item['id'],(value,item.get('finance_relevance') or 0,marked))
                if sentiment and type(value) in (int,float) and -1<=value<=1:
                    score=value*(item.get('importance') or 1)*math.exp(-(now-at)/7200)
                    samples+=1;bull+=max(0.,score);bear+=max(0.,-score)
            except (KeyError,TypeError,ValueError,OverflowError):continue
        for ident,title,marked in alerts:
            self._enqueue(conn,'alert',ident,title,now,marked)
        if theme:self._themes(conn,now,themes)
        if sentiment and samples>=5:
            index=50+45*(bull-bear)/(bull+bear+0.8)
            if index>=80 or index<=20:
                edge='偏热' if index>=80 else '偏冷'
                if not conn.execute("SELECT 1 FROM yushang_push_log WHERE kind='sentiment' AND created>?",(now-7200,)).fetchone():
                    self._enqueue(conn,'sentiment',str(int(now)),f'近 6 小时新闻情绪{edge} · 指数 {index:.1f}，已标注样本 {samples} 条。仅反映采集到的新闻。',now)

    def _themes(self,conn,now,themes):
        # Compare adjacent two-hour windows; count one story once in each window.
        from yushang_enrichment import _YUSHANG_LABELS
        def weighted(bucket):
            total=sum(row[1] for row in bucket.values())
            return sum(row[0]*row[1] for row in bucket.values())/total if total else None
        for code,(current,previous) in themes.items():
            if code not in _YUSHANG_LABELS or len(current)<3 or not previous:continue
            marked=max(row[2] for row in current.values())
            if not max(self.cfg['since'],now-600)<=marked<=now:continue
            score,prior=weighted(current),weighted(previous)
            if score is None or abs(score)<.5:continue
            flip=prior is not None and abs(prior)>.1 and score*prior<0
            if not flip and len(current)<max(6,2*len(previous)):continue
            if conn.execute('SELECT 1 FROM yushang_push_gate WHERE id=? AND at>?',(code,now-7200)).fetchone():continue
            move='情绪翻转' if flip else '事件数翻倍'
            text=f'{_YUSHANG_LABELS[code]} · {move}，近两小时 {len(current)} 个事件，前两小时 {len(previous)} 个。新闻加权情绪 {score:+.2f}。'
            if self._enqueue(conn,'theme',code+':'+str(marked),text,now,marked):
                conn.execute('INSERT OR REPLACE INTO yushang_push_gate VALUES(?,?)',(code,now))

    def _scan(self,now,slow):
        cfg=self.cfg
        with closing(self._db()) as conn,conn:
            if not cfg['enabled'] or not self.url:return
            if any(k in cfg['kinds'] for k in ('premarket','midday','postmarket')):
                for row in conn.execute("SELECT type,date,generated_at,text FROM yushang_briefings WHERE status='success' AND trigger IN ('auto','manual') AND generated_at>=?",(_yushang_iso(max(now-86400,cfg['since'])),)):
                    if row['type'] in cfg['kinds'] and row['text']:
                        self._enqueue(conn,row['type'],row['date'],row['text'],now,_yushang_epoch(row['generated_at']))
            if slow and 'ops' in cfg['kinds']:self._ops(conn,now)
            conn.commit()
            self._news(conn,now,slow)

    def _ops(self,conn,now):
        # One notice per failure episode. Never send raw provider errors, URLs or alert contents.
        cut=_yushang_iso(max(self.cfg['since'],now-1800))
        seen=set()
        for r in conn.execute('SELECT source_key,source_name,status,id,at FROM yushang_source_runs WHERE at>=? ORDER BY id DESC LIMIT 1000',(cut,)):
            source=r['source_key']
            if source in seen:continue
            seen.add(source)
            if r['status']!='error':continue
            last=conn.execute("SELECT coalesce(max(id),0) FROM yushang_source_runs WHERE source_key=? AND status='ok'",(source,)).fetchone()[0]
            fails=conn.execute("SELECT id,at FROM yushang_source_runs WHERE source_key=? AND id>? AND at>=? AND status='error' ORDER BY id LIMIT 3",(source,last,_yushang_iso(self.cfg['since']))).fetchall()
            if len(fails)==3:
                self._enqueue(conn,'ops','feed:'+str(fails[0]['id']),str(r['source_name'])[:90]+' 连续采集失败至少 3 次，请核对来源与网络。',now,_yushang_epoch(fails[2]['at']))
        logs=conn.execute("SELECT id,at,status FROM yushang_ai_logs WHERE at>=? AND status!='running' AND task NOT LIKE '%test%' ORDER BY id DESC LIMIT 3",(cut,)).fetchall()
        if len(logs)==3 and all(r['status']=='failed' for r in logs):
            if not conn.execute("SELECT 1 FROM yushang_push_gate WHERE id='ai' AND at>?",(now-1800,)).fetchone():
                if self._enqueue(conn,'ops','ai:'+str(logs[0]['id']),'AI 任务连续失败至少 3 次，请检查模型设置、额度和上游服务。',now,_yushang_epoch(logs[0]['at'])):
                    conn.execute("INSERT OR REPLACE INTO yushang_push_gate VALUES('ai',?)",(now,))
        for row in conn.execute("SELECT type,date,requested_at FROM yushang_briefings WHERE status='failed' AND requested_at>=?",(cut,)):
            self._enqueue(conn,'ops','brief:'+row['type']+row['date'],_YUSHANG_KINDS.get(row['type'],'简报')+'生成失败，请查看简报记录。',now,_yushang_epoch(row['requested_at']))

    def _calendar(self,revision,now):
        from yushang_calendar import yushang_calendar_request, yushang_timestamp
        day=datetime.fromtimestamp(now,_YUSHANG_CN).date().isoformat()
        params=urlencode(dict(from_at=day,to_at=day,importance=5,status='scheduled',limit=100))
        result=yushang_calendar_request(params)
        upcoming=[]
        for row in result.get('items',[]):
            if row.get('status')!='scheduled' or row.get('calendar_category')=='holiday' or row.get('importance')!=5:continue
            if str(row.get('id','')).startswith('local:'):continue
            try:at=yushang_timestamp(row['scheduled_at']).astimezone(_YUSHANG_CN)
            except (KeyError,ValueError,TypeError):continue
            if at.date().isoformat()!=day or (not row.get('date_only') and at.timestamp()<now):continue
            upcoming.append(('时间待定' if row.get('date_only') else at.strftime('%H:%M'))+' '+row['title'])
        if not upcoming:return
        with self.lock,closing(self._db()) as conn,conn:
            if revision==self.cfg['revision'] and not self.stop.is_set():
                self._enqueue(conn,'calendar',day,day+' · 北京时间'+('（部分来源）' if result.get('partial') else '')+'\n'+'\n'.join(upcoming[:3]),now)

    def _tick(self,now):
        calendar=False
        with self.lock:
            cfg=self.cfg
            if now>=self.cleanup_at:
                with closing(self._db()) as conn,conn:
                    conn.execute('DELETE FROM yushang_push_log WHERE created<?',(now-30*86400,))
                    conn.execute("UPDATE yushang_push_log SET status='unknown',due=NULL,code='回执未记录，未再次发送' WHERE status='sending' AND updated<?",(now-300,))
                    conn.execute('UPDATE yushang_push_log SET title=NULL,body=NULL WHERE body IS NOT NULL AND created<? AND status NOT IN (\'sending\',\'queued\',\'retry\')',(now-86400,))
                self.cleanup_at=now+3600
            if now>=self.scan_at:
                try:self._scan(now,now>=self.slow_at)
                except Exception as exc:_YUSHANG_LOG.warning('推送事件读取失败：%s',type(exc).__name__)
                self.scan_at=now+10
                if self.slow_at<=now:self.slow_at=now+60
            if (now>=self.calendar_at and cfg['enabled'] and self.url and 'calendar' in cfg['kinds']
                    and _yushang_in_hours(cfg,now) and datetime.fromtimestamp(now,_YUSHANG_CN).hour>=7):
                self.calendar_at=now+1800
                with closing(self._db()) as conn:
                    day=datetime.fromtimestamp(now,_YUSHANG_CN).date().isoformat()
                    calendar=not conn.execute('SELECT 1 FROM yushang_push_log WHERE event=?',(_yushang_hash(cfg['instance']+':calendar:'+day),)).fetchone()
        if self._dispatch(time.time()):self.wake.set()
        if calendar and not self.stop.is_set():self._calendar(cfg['revision'],now)

    def _run(self):
        while not self.stop.is_set():
            try:
                with self.lock:active=bool(self.cfg['enabled'] and self.url)
                if active or self.wake.is_set() or time.time()>=self.cleanup_at:
                    self.wake.clear();self._tick(time.time())
            except Exception as exc:
                _YUSHANG_LOG.warning('推送任务暂不可用：%s',type(exc).__name__)
                self.stop.wait(10)
            self.stop.wait(1)
