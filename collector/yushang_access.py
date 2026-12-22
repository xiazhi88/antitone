"""Per-instance data-plane credentials. A secret exits only the local create response."""
from contextlib import closing
from datetime import datetime, timezone
from hashlib import sha256
from ipaddress import IPv4Address, IPv4Network
from pathlib import Path
import re
import secrets
import sqlite3

_YUSHANG_PRIVATE=tuple(IPv4Network(s) for s in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16'))
_YUSHANG_FORMAT=re.compile(r'att_[0-9a-f]{64}')


def yushang_lan_ip(yushang_ip):
    try:
        yushang_address=IPv4Address(yushang_ip)
        return any(yushang_address in yushang_network for yushang_network in _YUSHANG_PRIVATE)
    except ValueError:
        return False


def yushang_endpoint_allowed(yushang_peer,yushang_local,yushang_host,yushang_port,yushang_lan):
    if yushang_peer=='127.0.0.1' and yushang_local=='127.0.0.1':
        yushang_names=['localhost','127.0.0.1']
    elif yushang_lan and yushang_lan_ip(yushang_peer) and yushang_lan_ip(yushang_local):
        yushang_names=[yushang_local]
    else:
        return False
    return any(yushang_host.lower()==f'{n}:{yushang_port}' or (yushang_port==80 and yushang_host.lower()==n) for n in yushang_names)


def yushang_key_init(yushang_db):
    yushang_db.execute('''CREATE TABLE IF NOT EXISTS yushang_api_keys(
        id TEXT PRIMARY KEY,name TEXT NOT NULL,prefix TEXT NOT NULL,digest TEXT NOT NULL UNIQUE,
        scope TEXT NOT NULL CHECK(scope IN ('read','write')),created_at TEXT NOT NULL,revoked_at TEXT)''')


def _yushang_read(yushang_path):
    return sqlite3.connect(Path(yushang_path).resolve().as_uri()+'?mode=ro',uri=True,timeout=3)


def yushang_key_list(yushang_path):
    with closing(_yushang_read(yushang_path)) as yushang_db:
        yushang_db.row_factory=sqlite3.Row
        return [dict(r) for r in yushang_db.execute('SELECT id,name,prefix,scope,created_at,revoked_at FROM yushang_api_keys ORDER BY created_at DESC')]


def _yushang_digest(yushang_secret):
    return sha256(yushang_secret.encode('ascii')).hexdigest()


def yushang_key_action(yushang_path,yushang_body):
    yushang_at=datetime.now(timezone.utc).isoformat().replace('+00:00','Z')
    with closing(sqlite3.connect(yushang_path,timeout=4)) as yushang_db,yushang_db:
        yushang_db.execute('BEGIN IMMEDIATE')
        if yushang_body.get('action')=='create':
            yushang_name=yushang_body.get('name');yushang_scope=yushang_body.get('scope','read')
            if (set(yushang_body)-{'name','action','scope'} or yushang_scope not in ('read','write') or not isinstance(yushang_name,str)
                or not 1<=len(yushang_name.strip())<=60 or not yushang_name.isprintable() or 'att_' in yushang_name):
                raise ValueError('请填写 1 至 60 字的用途名称和有效权限，不要填写密钥')
            if yushang_db.execute('SELECT count(*) FROM yushang_api_keys WHERE revoked_at IS NULL').fetchone()[0]>=100:
                raise ValueError('有效密钥已达 100 个，请先撤销不再使用的密钥')
            yushang_secret='att_'+secrets.token_hex(32);yushang_id=secrets.token_hex(16)
            yushang_db.execute('INSERT INTO yushang_api_keys(id,name,prefix,digest,scope,created_at) VALUES(?,?,?,?,?,?)',
                (yushang_id,yushang_name.strip(),yushang_secret[:12],_yushang_digest(yushang_secret),yushang_scope,yushang_at))
            return dict(id=yushang_id,name=yushang_name.strip(),prefix=yushang_secret[:12],scope=yushang_scope,created_at=yushang_at,api_key=yushang_secret)
        if yushang_body.get('action')=='revoke' and yushang_body.get('confirm') is True:
            yushang_id=yushang_body.get('id')
            if not isinstance(yushang_id,str) or not re.fullmatch('[a-f0-9]{32}',yushang_id):raise ValueError('密钥编号无效')
            if not yushang_db.execute('UPDATE yushang_api_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL',(yushang_at,yushang_id)).rowcount:
                raise ValueError('密钥不存在或已经撤销')
            return {'ok':True}
        raise ValueError('请确认密钥操作')


def yushang_bearer(yushang_headers, yushang_prefix):
    """Return a single, unambiguous credential of the expected domain."""
    yushang_values = yushang_headers.get_all('Authorization', [])
    if len(yushang_values) != 1:
        return None
    yushang_match = re.fullmatch(r'(?i:Bearer) (' + re.escape(yushang_prefix) + r'[0-9a-f]{64})', yushang_values[0])
    return yushang_match[1] if yushang_match else None


def yushang_key_scope(yushang_path,yushang_keys):
    if len(yushang_keys)!=1 or not _YUSHANG_FORMAT.fullmatch(yushang_keys[0]):return None
    with closing(_yushang_read(yushang_path)) as yushang_db:
        yushang_row=yushang_db.execute('SELECT scope FROM yushang_api_keys WHERE digest=? AND revoked_at IS NULL',
            (_yushang_digest(yushang_keys[0]),)).fetchone()
        return yushang_row[0] if yushang_row else None
