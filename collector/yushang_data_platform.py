"""Data platform: restricted declarative JSON feeds and evidence-based source health."""
from __future__ import annotations

import json
import math
import re
import sqlite3
from datetime import datetime, timezone, timedelta
from email.utils import parsedate_to_datetime
from urllib.parse import urljoin

from yushang_rss import (YushangRawItem, yushang_http_url, yushang_url_key,
                         yushang_strip_html, yushang_parse_iso_time, yushang_parse_feed)


class YushangMappingError(ValueError):
    pass


def yushang_mapping(raw):
    required = {'items_path', 'link_field', 'title_field', 'published_field'}
    allowed = required | {'body_field','summary_field','author_field','naive_tz_offset_hours'}
    if not isinstance(raw, dict) or set(raw)-allowed or not required.issubset(raw):
        raise YushangMappingError('请检查 JSON 映射，列表、标题、链接和发布时间字段必须填写')
    out={}
    for name, value in raw.items():
        if name not in required and (value is None or value==''):continue
        if name=='naive_tz_offset_hours':
            if type(value) not in (int,float) or not math.isfinite(value) or not -12<=value<=14:
                raise YushangMappingError('时区偏移须是 -12 至 14 之间的数字')
        elif not (name=='items_path' and value=='$'):
            if not isinstance(value,str) or not re.fullmatch(r'[\w-]{1,50}(?:\.[\w-]{1,50}){0,7}',value):
                raise YushangMappingError('映射只支持点分字段，顶层数组请填 $')
        out[name]=value
    if 'body_field' in out and 'summary_field' in out:raise YushangMappingError('摘要字段请只选 body_field 或 summary_field')
    return out


def _get(obj,path):
    if not path:return None
    if path=='$':return obj
    for segment in path.split('.'):
        if not isinstance(obj,dict):return None
        obj=obj.get(segment)
    return obj


def _stamp(value,offset):
    try:
        if type(value) in (int,float) or (isinstance(value,str) and re.fullmatch(r'\d{10}|\d{13}',value)):
            num=float(value)
            if not 1e8<=num<1e10 and not 1e11<=num<1e13:return None
            return datetime.fromtimestamp(num/1000 if num>=1e11 else num,timezone.utc)
        if not isinstance(value,str) or not 5<len(value)<=80:return None
        try:stamp=yushang_parse_iso_time(value.strip())
        except ValueError:stamp=parsedate_to_datetime(value.strip())
        if stamp.tzinfo is None:
            if offset is None:return None
            stamp=stamp.replace(tzinfo=timezone(timedelta(hours=offset)))
        return stamp.astimezone(timezone.utc)
    except (ValueError,OverflowError,TypeError,OSError):return None


def yushang_parse_source(data,base,mapping=None):
    if mapping is None:return yushang_parse_feed(data,base)
    spec=yushang_mapping(mapping)
    try:payload=json.loads(data.decode('utf-8-sig'))
    except (ValueError,RecursionError) as exc:raise YushangMappingError('响应不是有效 UTF-8 JSON') from exc
    rows=_get(payload,spec['items_path'])
    if not isinstance(rows,list) or len(rows)>3000:
        raise YushangMappingError('映射没有指向列表，或返回条数超过 3000')
    results=[]
    for row in rows:
        def field(name,limit):
            v=_get(row,spec.get(name))
            if not isinstance(v,str):return ''
            return v[:limit].encode('utf8','replace').decode().strip()
        try:link=urljoin(base,field('link_field',4096))
        except ValueError:link=''
        if not yushang_http_url(link) or yushang_url_key(link)==yushang_url_key(base):link=''
        title=yushang_strip_html(field('title_field',1500))
        stamp=_stamp(_get(row,spec['published_field']),spec.get('naive_tz_offset_hours'))
        text=yushang_strip_html(field('summary_field',16000) or field('body_field',16000))
        results.append(YushangRawItem(link,title,text,field('author_field',250) or None,stamp))
    if rows and not any(r.yushang_link and r.yushang_title and r.yushang_epoch for r in results):
        raise YushangMappingError('没有有效报道，请检查链接、标题和发布时间映射及时区')
    return results


def yushang_init_platform(conn):
    conn.execute('''CREATE TABLE IF NOT EXISTS yushang_provenance(
      seq INTEGER PRIMARY KEY REFERENCES yushang_news(yushang_seq), source_key TEXT NOT NULL,
      lang TEXT NOT NULL, received TEXT NOT NULL)''')
    conn.execute('CREATE INDEX IF NOT EXISTS yushang_arrivals ON yushang_provenance(source_key,received)')
    conn.execute('CREATE INDEX IF NOT EXISTS yushang_source_time ON yushang_news(yushang_source_name,yushang_published_at)')
    conn.execute('''CREATE TABLE IF NOT EXISTS yushang_source_runs(
        id INTEGER PRIMARY KEY AUTOINCREMENT, source_key TEXT, source_name TEXT, at TEXT, status TEXT,
        inserted INTEGER, duplicates INTEGER, skipped INTEGER, latest_article TEXT, error TEXT, duration_ms INTEGER)''')
    conn.execute('CREATE INDEX IF NOT EXISTS yushang_runs_source ON yushang_source_runs(source_key,id DESC)')


def yushang_save_run(conn, key, name, row):
    conn.execute('''INSERT INTO yushang_source_runs(source_key,source_name,at,status,inserted,duplicates,skipped,latest_article,error,duration_ms)
                    VALUES (?,?,?,?,?,?,?,?,?,?)''',(key,name,row['at'],row['status'],row.get('inserted'),row.get('duplicates'),row.get('skipped'),row.get('latest_article'),row.get('error'),row.get('duration_ms')))
    conn.execute('DELETE FROM yushang_source_runs WHERE id <= (SELECT MAX(id) FROM yushang_source_runs)-5000')


def yushang_read_runs(conn):
    rows=conn.execute('SELECT source_name AS source,at,status,inserted,duplicates,skipped,latest_article,error,duration_ms FROM yushang_source_runs ORDER BY id DESC LIMIT 120')
    return [{k:v for k,v in dict(row).items() if v is not None} for row in rows]


def _iso(dt):
    return dt.astimezone(timezone.utc).isoformat(timespec='microseconds').replace('+00:00','Z')


def yushang_statistics(conn,now):
    """Source dates and wall-clock arrivals are intentionally separate measures."""
    now=now.astimezone(timezone(timedelta(hours=8)))
    floor=_iso(now.replace(hour=0,minute=0,second=0,microsecond=0))
    end=_iso(now);day=_iso(now-timedelta(hours=24))
    first=now.replace(minute=0,second=0,microsecond=0)-timedelta(hours=23)
    group=list(conn.execute('''SELECT n.yushang_source_name name,COUNT(*) total,
        SUM(n.yushang_published_at BETWEEN ? AND ?) today,MAX(n.yushang_published_at) latest_article,
        COUNT(a.news_id) annotated, SUM(n.yushang_published_at BETWEEN ? AND ?) last24h
        FROM yushang_news n LEFT JOIN yushang_ai_results a ON a.news_id=n.yushang_id
        GROUP BY n.yushang_source_name ORDER BY today DESC,total DESC,name''',(floor,end,day,end)))
    stats={k:sum(r[k] for r in group) for k in ('total','today','annotated','last24h')}
    stats['by_source']=[dict(row) for row in group]
    stats.update(dict(conn.execute('''SELECT (SELECT COUNT(*) FROM yushang_story_members WHERE yushang_news_seq=yushang_story_seq) stories,
         (SELECT COUNT(*) FROM yushang_signal_rules) rules, (SELECT COUNT(*) FROM yushang_signal_hits) hits''').fetchone()))
    stats['duplicates']=stats['total']-stats['stories']
    hours=dict(conn.execute('''SELECT substr(yushang_published_at,1,13) hour,COUNT(*) FROM yushang_news
                              WHERE yushang_published_at BETWEEN ? AND ? GROUP BY hour''',(_iso(first),end)))
    starts=[_iso(first+timedelta(hours=i)) for i in range(24)]
    stats['hours']=[{'at':at,'count':hours.get(at[:13],0)} for at in starts]
    return stats


def yushang_diagnose(conn,row,now):
    key=row['id'];cutoff=_iso(now-timedelta(hours=24));week=_iso(now-timedelta(days=7))
    last,ingested=conn.execute('SELECT MAX(received),SUM(received>=?) FROM yushang_provenance WHERE source_key=?',(cutoff,key)).fetchone()
    sample=conn.execute('SELECT * FROM yushang_source_runs WHERE source_key=? ORDER BY id DESC LIMIT 1',(key,)).fetchone()
    failures=0
    if sample:
        failures=conn.execute('''SELECT COUNT(*) FROM yushang_source_runs WHERE source_key=? AND status='error' AND id>
           COALESCE((SELECT MAX(id) FROM yushang_source_runs WHERE source_key=? AND status='ok'),0)''',(key,key)).fetchone()[0]
        if row.get('status')=='pending' and row.get('enabled'):
            row.update({k:sample[k] for k in ('status','error','inserted','duplicates','skipped','duration_ms','latest_article') if sample[k] is not None})
            row['last_checked']=sample['at']
    latest=row.get('latest_article')
    if not row['enabled']:verdict='未启用'
    elif failures or row.get('status')=='error':verdict='请求或解析失败'
    elif not sample:verdict='等待首轮检查'
    elif latest and latest>_iso(now+timedelta(minutes=5)):verdict='来源时间异常'
    elif ingested:verdict='近 24 小时有入库'
    elif row.get('duplicates') and latest and latest>=week:verdict='已收录，无新增'
    elif last and last>=week:verdict='近期无新增'
    elif not latest:verdict='缺少有效发布时间'
    elif latest<week:verdict='源内容较旧，核对更新频率'
    elif row.get('skipped'):verdict='有新内容未入库，检查映射'
    else:verdict='证据不足，等待下轮'
    row.update(last_ingested_at=last,ingested_24h=ingested or 0,failures=failures,verdict=verdict)
