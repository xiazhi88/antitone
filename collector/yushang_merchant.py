"""Opt-in merchant entitlements. No network calls or legacy table changes."""
from contextlib import closing, contextmanager
from hashlib import sha256
import json
import re
import secrets
import sqlite3
import threading
import time

from yushang_signals import yushang_merchant_signal_init

YUSHANG_TTL = 90
_YUSHANG_DEFAULT = {'plan_id': 'default', 'name': '默认权益', 'seats': 1, 'rpm': 120,
                    'parallel': 6, 'signals_write': False, 'takeover': True}
_YUSHANG_ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,79}')
_YUSHANG_CUSTOMER = re.compile(r'[0-9a-f]{32}')
_YUSHANG_KEY = re.compile(r'atm_[0-9a-f]{64}')
_YUSHANG_UNSAFE = re.compile(r'(?:att_|atm_|ats_|ata_)[A-Za-z0-9]{8,}', re.I)


class YushangMerchantError(ValueError):
    def __init__(self, yushang_status, yushang_code, yushang_retry=None):
        super().__init__(yushang_code)
        self.status = yushang_status
        self.body = {'error': yushang_code}
        if yushang_retry is not None:
            self.body['retry_at'] = yushang_retry


def _yushang_digest(yushang_value):
    return sha256(yushang_value.encode('utf-8')).hexdigest()


def _yushang_json(yushang_value):
    return json.dumps(yushang_value, ensure_ascii=True, sort_keys=True, separators=(',', ':'), allow_nan=False)


def _yushang_id(yushang_value):
    if not isinstance(yushang_value, str) or not _YUSHANG_ID.fullmatch(yushang_value) or _YUSHANG_UNSAFE.search(yushang_value):
        raise YushangMerchantError(400, 'invalid_reference')
    return yushang_value


def _yushang_expiry(yushang_value, yushang_now):
    if yushang_value is not None and (type(yushang_value) is not int or not yushang_now < yushang_value <= 253402300799):
        raise YushangMerchantError(400, 'invalid_expiry')
    return yushang_value


def _yushang_status(yushang_customer, yushang_now):
    yushang_exp = yushang_customer['expires_at']
    return 'expired' if yushang_customer['status'] == 'active' and yushang_exp is not None and yushang_exp <= yushang_now else yushang_customer['status']


def yushang_merchant_session_customer(yushang_db, yushang_digest, yushang_now):
    yushang_row = yushang_db.execute('''SELECT c.customer_id,c.status,c.expires_at,
        s.lease_until,s.generation,c.generation,p.signals_write,p.rpm,p.parallel
        FROM yushang_merchant_sessions s JOIN yushang_merchant_customers c USING(customer_id)
        JOIN yushang_merchant_plans p USING(plan_id) WHERE s.token_digest=?''', (yushang_digest,)).fetchone()
    if yushang_row is None or yushang_row[4] != yushang_row[5] or yushang_row[1] == 'revoked':
        raise YushangMerchantError(401, 'invalid_session')
    if yushang_row[2] is not None and yushang_row[2] <= yushang_now:
        raise YushangMerchantError(403, 'expired')
    if yushang_row[1] != 'active':
        raise YushangMerchantError(403, 'paused')
    if yushang_row[3] <= yushang_now:
        raise YushangMerchantError(401, 'invalid_session')
    return yushang_row


class YushangMerchant:
    """One authority per collector. SQLite serializes ownership and persistent limits."""
    def __init__(self, yushang_path, yushang_manage_secret=None):
        if yushang_manage_secret is not None and not re.fullmatch(r'ata_[0-9a-f]{64}', yushang_manage_secret):
            raise ValueError('ANTITONE_MERCHANT_MANAGE_TOKEN must be ata_ followed by 64 lowercase hex digits')
        self.yushang_path = yushang_path
        self.yushang_manage_digest = _yushang_digest(yushang_manage_secret) if yushang_manage_secret else None
        self.yushang_parallel_lock = threading.Lock()
        self.yushang_inflight = {}
        self.yushang_gate_windows = {}
        with self.yushang_transaction() as yushang_db:
            yushang_db.execute('''CREATE TABLE IF NOT EXISTS yushang_merchant_plans(
                plan_id TEXT PRIMARY KEY,name TEXT NOT NULL,seats INTEGER NOT NULL,rpm INTEGER NOT NULL,
                parallel INTEGER NOT NULL,signals_write INTEGER NOT NULL,takeover INTEGER NOT NULL)''')
            yushang_db.execute('''CREATE TABLE IF NOT EXISTS yushang_merchant_customers(
                customer_id TEXT PRIMARY KEY, customer_ref TEXT NOT NULL UNIQUE, plan_id TEXT NOT NULL REFERENCES yushang_merchant_plans,
                status TEXT NOT NULL,expires_at INTEGER,generation INTEGER NOT NULL, key_digest TEXT UNIQUE,
                prefix TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,last_takeover INTEGER NOT NULL DEFAULT 0)''')
            yushang_db.execute('''CREATE TABLE IF NOT EXISTS yushang_merchant_sessions(
                customer_id TEXT NOT NULL REFERENCES yushang_merchant_customers,client_id TEXT NOT NULL, session_id TEXT NOT NULL UNIQUE,
                token_digest TEXT NOT NULL UNIQUE,generation INTEGER NOT NULL,opened_at INTEGER NOT NULL,lease_until INTEGER NOT NULL,
                PRIMARY KEY(customer_id,client_id))''')
            yushang_db.execute('CREATE INDEX IF NOT EXISTS yushang_merchant_lease_time ON yushang_merchant_sessions(lease_until)')
            yushang_db.execute('''CREATE TABLE IF NOT EXISTS yushang_merchant_displaced(
                customer_id TEXT NOT NULL REFERENCES yushang_merchant_customers,client_id TEXT NOT NULL,
                blocked_until INTEGER NOT NULL,PRIMARY KEY(customer_id,client_id))''')
            yushang_db.execute('CREATE INDEX IF NOT EXISTS yushang_merchant_displaced_time ON yushang_merchant_displaced(blocked_until)')
            yushang_db.execute('''CREATE TABLE IF NOT EXISTS yushang_merchant_events(
                event_id TEXT PRIMARY KEY, request_digest TEXT NOT NULL, result TEXT NOT NULL)''')
            yushang_db.execute('''CREATE TABLE IF NOT EXISTS yushang_merchant_audit(
                seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
                customer_id TEXT,plan_id TEXT,event_id TEXT,result TEXT NOT NULL)''')
            yushang_db.execute('''CREATE TABLE IF NOT EXISTS yushang_merchant_stats(
                customer_id TEXT PRIMARY KEY REFERENCES yushang_merchant_customers,minute INTEGER NOT NULL,
                used INTEGER NOT NULL,accepted INTEGER NOT NULL,rate_limited INTEGER NOT NULL,parallel_limited INTEGER NOT NULL)''')
            yushang_db.execute('''INSERT INTO yushang_merchant_plans VALUES(:plan_id,:name,:seats,:rpm,:parallel,:signals_write,:takeover)
                ON CONFLICT DO NOTHING''', _YUSHANG_DEFAULT)
            yushang_merchant_signal_init(yushang_db)

    @contextmanager
    def yushang_transaction(self, yushang_readonly=False):
        yushang_uri = self.yushang_path.resolve().as_uri() + ('?mode=ro' if yushang_readonly else '?mode=rw')
        with closing(sqlite3.connect(yushang_uri, uri=True, timeout=3)) as yushang_db, yushang_db:
            yushang_db.row_factory = sqlite3.Row
            yushang_db.execute('PRAGMA foreign_keys=ON')
            yushang_db.execute('BEGIN' if yushang_readonly else 'BEGIN IMMEDIATE')
            yield yushang_db

    def yushang_manage_allowed(self, yushang_secret):
        return bool(self.yushang_manage_digest and yushang_secret and
                    secrets.compare_digest(self.yushang_manage_digest, _yushang_digest(yushang_secret)))

    def yushang_gate(self, yushang_scope, yushang_ceiling):
        """Bound session entry/automation calls globally, even with invalid credentials."""
        yushang_now = int(time.monotonic())
        with self.yushang_parallel_lock:
            yushang_start, yushang_count = self.yushang_gate_windows.get(yushang_scope, (yushang_now, 0))
            if yushang_now >= yushang_start + 60:
                yushang_start, yushang_count = yushang_now, 0
            if yushang_count >= yushang_ceiling:
                raise YushangMerchantError(429, 'rate_limited', int(time.time()) + max(1, yushang_start + 60 - yushang_now))
            self.yushang_gate_windows[yushang_scope] = (yushang_start, yushang_count + 1)

    def _yushang_audit(self, yushang_db, yushang_now, yushang_actor, yushang_action, *,
                        yushang_customer=None, yushang_plan=None, yushang_event=None, yushang_result='ok'):
        yushang_db.execute('''INSERT INTO yushang_merchant_audit(at,actor,action,customer_id,plan_id,event_id,result)
            VALUES(?,?,?,?,?,?,?)''', (yushang_now, yushang_actor, yushang_action, yushang_customer, yushang_plan, yushang_event, yushang_result))

    def _yushang_customer(self, yushang_db, yushang_ref=None, yushang_id_value=None):
        if yushang_id_value is not None:
            if not isinstance(yushang_id_value, str) or not _YUSHANG_CUSTOMER.fullmatch(yushang_id_value):
                raise YushangMerchantError(400, 'invalid_customer')
            return yushang_db.execute('SELECT * FROM yushang_merchant_customers WHERE customer_id=?', (yushang_id_value,)).fetchone()
        return yushang_db.execute('SELECT * FROM yushang_merchant_customers WHERE customer_ref=?', (_yushang_id(yushang_ref),)).fetchone()

    def _yushang_public(self, yushang_row, yushang_now):
        yushang_result = {yushang_name: yushang_row[yushang_name] for yushang_name in
                          ('customer_id','customer_ref','plan_id','prefix','expires_at','created_at','updated_at')}
        yushang_result['status'] = _yushang_status(yushang_row, yushang_now)
        return yushang_result

    def yushang_manage(self, yushang_body, yushang_actor):
        yushang_action = yushang_body.get('action')
        if yushang_action == 'status':
            if set(yushang_body) != {'action','customer_ref'}:
                raise YushangMerchantError(400, 'invalid_request')
            with self.yushang_transaction(True) as yushang_db:
                yushang_row = self._yushang_customer(yushang_db, yushang_body['customer_ref'])
                if yushang_row is None:
                    raise YushangMerchantError(404, 'customer_not_found')
                return self._yushang_public(yushang_row, int(time.time()))
        yushang_fields = {'open': {'customer_ref','plan_id','expires_at'}, 'extend': {'customer_ref','expires_at'},
                          'pause': {'customer_ref'}, 'resume': {'customer_ref'}, 'revoke': {'customer_ref'},
                          'reset': {'customer_ref'}, 'end_sessions': {'customer_ref'}, 'set_plan': {'customer_ref','plan_id'}}
        if yushang_actor == 'local':
            yushang_fields['save_plan'] = set(_YUSHANG_DEFAULT)
            yushang_fields['open'].add('duration_days')
            yushang_fields['extend'].add('duration_days')
        if not isinstance(yushang_action, str) or yushang_action not in yushang_fields or set(yushang_body) - ({'action','event_id'} | yushang_fields[yushang_action]):
            raise YushangMerchantError(400, 'invalid_request')
        yushang_event_id = _yushang_id(yushang_body.get('event_id'))
        yushang_request = _yushang_digest(_yushang_json(yushang_body))
        with self.yushang_transaction() as yushang_db:
            yushang_now = int(time.time())
            yushang_prior = yushang_db.execute('SELECT * FROM yushang_merchant_events WHERE event_id=?', (yushang_event_id,)).fetchone()
            if yushang_prior:
                if yushang_prior['request_digest'] != yushang_request:
                    raise YushangMerchantError(409, 'event_conflict')
                return {**json.loads(yushang_prior['result']), 'replayed': True}
            if yushang_action == 'save_plan':
                yushang_result = self._yushang_save_plan(yushang_db, yushang_body)
                yushang_key = None
            else:
                yushang_result, yushang_key = self._yushang_change(yushang_db, yushang_body, yushang_now)
            yushang_db.execute('INSERT INTO yushang_merchant_events VALUES(?,?,?)',
                              (yushang_event_id, yushang_request, _yushang_json(yushang_result)))
            self._yushang_audit(yushang_db, yushang_now, yushang_actor, yushang_action,
                                yushang_customer=yushang_result.get('customer_id'), yushang_plan=yushang_result.get('plan_id'),
                                yushang_event=yushang_event_id)
            return {**yushang_result, **({'api_key': yushang_key} if yushang_key else {})}

    def _yushang_save_plan(self, yushang_db, yushang_body):
        yushang_plan = {yushang_name: yushang_body.get(yushang_name) for yushang_name in _YUSHANG_DEFAULT}
        _yushang_id(yushang_plan['plan_id'])
        yushang_name = yushang_plan['name']
        if not isinstance(yushang_name, str) or not 1 <= len(yushang_name.strip()) <= 60 or not yushang_name.isprintable() or _YUSHANG_UNSAFE.search(yushang_name):
            raise YushangMerchantError(400, 'invalid_plan')
        for yushang_field, yushang_min, yushang_max in (('seats',0,32),('rpm',1,3600),('parallel',1,24)):
            if type(yushang_plan[yushang_field]) is not int or not yushang_min <= yushang_plan[yushang_field] <= yushang_max:
                raise YushangMerchantError(400, 'invalid_plan')
        if any(type(yushang_plan[yushang_field]) is not bool for yushang_field in ('signals_write','takeover')):
            raise YushangMerchantError(400, 'invalid_plan')
        yushang_old = yushang_db.execute('SELECT seats FROM yushang_merchant_plans WHERE plan_id=?', (yushang_plan['plan_id'],)).fetchone()
        if yushang_old is None and yushang_db.execute('SELECT count(*) FROM yushang_merchant_plans').fetchone()[0] >= 100:
            raise YushangMerchantError(409, 'plan_limit')
        yushang_db.execute('''INSERT INTO yushang_merchant_plans VALUES(:plan_id,:name,:seats,:rpm,:parallel,:signals_write,:takeover)
            ON CONFLICT(plan_id) DO UPDATE SET name=excluded.name,seats=excluded.seats,rpm=excluded.rpm,
            parallel=excluded.parallel,signals_write=excluded.signals_write,takeover=excluded.takeover''', yushang_plan)
        if yushang_old and yushang_plan['seats'] and (not yushang_old[0] or yushang_plan['seats'] < yushang_old[0]):
            yushang_db.execute('DELETE FROM yushang_merchant_sessions WHERE customer_id IN (SELECT customer_id FROM yushang_merchant_customers WHERE plan_id=?)',
                              (yushang_plan['plan_id'],))
        return yushang_plan

    def _yushang_change(self, yushang_db, yushang_body, yushang_now):
        yushang_action = yushang_body['action']
        yushang_ref = _yushang_id(yushang_body.get('customer_ref'))
        yushang_row = self._yushang_customer(yushang_db, yushang_ref)
        yushang_key = None
        if yushang_action == 'open' and yushang_row is not None:
            raise YushangMerchantError(409, 'customer_exists')
        if yushang_action != 'open' and yushang_row is None:
            raise YushangMerchantError(404, 'customer_not_found')
        if yushang_row is not None and yushang_row['status'] == 'revoked':
            raise YushangMerchantError(409, 'customer_revoked')
        # Derive the deadline *after* idempotency lookup, while holding the same
        # write transaction as the entitlement update. Never round down a term.
        if 'duration_days' in yushang_body:
            yushang_days = yushang_body['duration_days']
            if 'expires_at' in yushang_body or type(yushang_days) is not int or not 1 <= yushang_days <= 36500:
                raise YushangMerchantError(400, 'invalid_duration')
            yushang_base = max(yushang_now, (yushang_row['expires_at'] or 0) if yushang_row else 0)
            yushang_body = dict(yushang_body, expires_at=yushang_base+yushang_days*86400)
        if yushang_action in ('open','set_plan'):
            yushang_plan = _yushang_id(yushang_body.get('plan_id', 'default' if yushang_action == 'open' else None))
            if not yushang_db.execute('SELECT 1 FROM yushang_merchant_plans WHERE plan_id=?', (yushang_plan,)).fetchone():
                raise YushangMerchantError(404, 'plan_not_found')
        if yushang_action == 'open':
            yushang_exp = _yushang_expiry(yushang_body.get('expires_at'), yushang_now)
            yushang_id_value = secrets.token_hex(16)
            yushang_key = 'atm_' + secrets.token_hex(32)
            yushang_db.execute('''INSERT INTO yushang_merchant_customers
                (customer_id,customer_ref,plan_id,status,expires_at,generation,key_digest,prefix,created_at,updated_at)
                VALUES(?,?,?,'active',?,1,?,?,?,?)''', (yushang_id_value, yushang_ref, yushang_plan, yushang_exp,
                _yushang_digest(yushang_key), yushang_key[:12], yushang_now, yushang_now))
        else:
            yushang_id_value = yushang_row['customer_id']
            yushang_values = {'updated_at': yushang_now}
            if yushang_action == 'extend':
                if 'expires_at' not in yushang_body:
                    raise YushangMerchantError(400, 'invalid_expiry')
                yushang_exp = _yushang_expiry(yushang_body['expires_at'], yushang_now)
                if yushang_exp is not None and (yushang_row['expires_at'] is None or yushang_exp <= yushang_row['expires_at']):
                    raise YushangMerchantError(409, 'extension_must_increase')
                if _yushang_status(yushang_row, yushang_now) == 'expired':
                    yushang_values['generation'] = yushang_row['generation'] + 1
                yushang_values['expires_at'] = yushang_exp
            elif yushang_action in ('pause','resume','revoke'):
                yushang_values['status'] = {'pause':'paused','resume':'active','revoke':'revoked'}[yushang_action]
                yushang_values['generation'] = yushang_row['generation'] + 1
                if yushang_action == 'revoke':
                    yushang_values['key_digest'] = None
            elif yushang_action == 'reset':
                yushang_key = 'atm_' + secrets.token_hex(32)
                yushang_values.update(key_digest=_yushang_digest(yushang_key), prefix=yushang_key[:12], generation=yushang_row['generation'] + 1)
            elif yushang_action == 'end_sessions':
                yushang_values['generation'] = yushang_row['generation'] + 1
            elif yushang_action == 'set_plan':
                yushang_values.update(plan_id=yushang_plan, generation=yushang_row['generation'] + 1)
            if 'generation' in yushang_values:
                yushang_db.execute('DELETE FROM yushang_merchant_sessions WHERE customer_id=?', (yushang_id_value,))
                yushang_db.execute('DELETE FROM yushang_merchant_displaced WHERE customer_id=?', (yushang_id_value,))
            yushang_db.execute('UPDATE yushang_merchant_customers SET '+','.join(yushang_field+'=?' for yushang_field in yushang_values)+
                               ' WHERE customer_id=?', (*yushang_values.values(), yushang_id_value))
        return self._yushang_public(self._yushang_customer(yushang_db, yushang_id_value=yushang_id_value), yushang_now), yushang_key

    def yushang_state(self, yushang_after='', yushang_query='', yushang_state='all'):
        if yushang_after and not _YUSHANG_CUSTOMER.fullmatch(yushang_after):
            raise YushangMerchantError(400, 'invalid_cursor')
        if (len(yushang_query)>80 or not yushang_query.isprintable() or _YUSHANG_UNSAFE.search(yushang_query)
                or yushang_state not in ('all','active','expiring','expired','paused','revoked','online')):
            raise YushangMerchantError(400, 'invalid_request')
        # One read snapshot: totals cover the whole business, matched is before
        # pagination, and a customer with multiple active leases counts only once.
        yushang_view = '''WITH customers AS (
            SELECT customer_id,customer_ref,plan_id,status,prefix,created_at,updated_at,expires_at,
                CASE WHEN status='active' AND expires_at<=:now THEN 'expired' ELSE status END AS effective,
                EXISTS(SELECT 1 FROM yushang_merchant_sessions s WHERE s.customer_id=c.customer_id
                    AND s.generation=c.generation AND s.lease_until>:now) AS live
            FROM yushang_merchant_customers c),
            flags AS (SELECT *, effective='active' AND live AS online,
                effective='active' AND expires_at IS NOT NULL AND expires_at<=:soon AS expiring FROM customers),
            filtered AS (SELECT *, instr(lower(customer_ref),lower(:q))>0 AND
                (:state='all' OR :state=effective OR (:state='online' AND online)
                    OR (:state='expiring' AND expiring)) AS matched FROM flags) '''
        with self.yushang_transaction(True) as yushang_db:
            yushang_now = int(time.time())
            yushang_params = dict(now=yushang_now,soon=yushang_now+7*86400,q=yushang_query.strip(),
                                  state=yushang_state,after=yushang_after)
            yushang_summary = dict(yushang_db.execute(yushang_view+'''SELECT count(*) total,
                count(CASE WHEN effective='active' THEN 1 END) active,
                count(CASE WHEN effective='expired' THEN 1 END) expired,
                count(CASE WHEN effective='paused' THEN 1 END) paused,
                count(CASE WHEN effective='revoked' THEN 1 END) revoked,
                count(CASE WHEN expiring THEN 1 END) expiring,
                count(CASE WHEN online THEN 1 END) online,
                count(CASE WHEN matched THEN 1 END) matched FROM filtered''', yushang_params).fetchone())
            yushang_rows = yushang_db.execute(yushang_view+'''SELECT * FROM filtered WHERE matched
                AND customer_id>:after ORDER BY customer_id LIMIT 101''', yushang_params).fetchall()
            yushang_customers = [self._yushang_public(yushang_row, yushang_now) for yushang_row in yushang_rows[:100]]
            for yushang_customer in yushang_customers:
                yushang_id_value = yushang_customer['customer_id']
                yushang_customer['online'] = 0
                yushang_customer['session_details'] = []
                if yushang_customer['status'] == 'active':
                    yushang_customer['online'] = yushang_db.execute('SELECT count(*) FROM yushang_merchant_sessions WHERE customer_id=? AND lease_until>?',
                                                                  (yushang_id_value,yushang_now)).fetchone()[0]
                    yushang_customer['session_details'] = [dict(yushang_row) for yushang_row in yushang_db.execute(
                        '''SELECT session_id,opened_at,lease_until FROM yushang_merchant_sessions WHERE customer_id=? AND lease_until>?
                        ORDER BY opened_at DESC,session_id LIMIT 32''',(yushang_id_value,yushang_now))]
                yushang_stat = yushang_db.execute('SELECT minute,used,accepted,rate_limited,parallel_limited FROM yushang_merchant_stats WHERE customer_id=?',
                                                 (yushang_id_value,)).fetchone()
                yushang_customer['limits'] = dict(yushang_stat) if yushang_stat else {'minute': 0, 'used': 0, 'accepted': 0, 'rate_limited': 0, 'parallel_limited': 0}
                if yushang_customer['limits']['minute'] != yushang_now // 60:
                    yushang_customer['limits']['used'] = 0
            yushang_plans = [dict(yushang_row) for yushang_row in yushang_db.execute('SELECT * FROM yushang_merchant_plans ORDER BY plan_id')]
            yushang_audit = [dict(yushang_row) for yushang_row in yushang_db.execute('SELECT * FROM yushang_merchant_audit ORDER BY seq DESC LIMIT 100')]
            return {'enabled': True, 'automation': self.yushang_manage_digest is not None, 'now': yushang_now,
                    'customers': yushang_customers, 'plans': yushang_plans, 'audit': yushang_audit, 'summary': yushang_summary,
                    'next_cursor': yushang_customers[-1]['customer_id'] if len(yushang_rows) > 100 else None}

    def yushang_session(self, yushang_body, yushang_key, yushang_token):
        yushang_action = yushang_body.get('action')
        yushang_client = yushang_body.get('client_id')
        yushang_takeover = yushang_body.get('takeover', False)
        if (set(yushang_body) - {'action','client_id','takeover'} or yushang_action not in ('open','renew','release')
            or not isinstance(yushang_client,str) or not _YUSHANG_CUSTOMER.fullmatch(yushang_client)
            or type(yushang_takeover) is not bool or (yushang_action != 'open' and yushang_takeover)):
            raise YushangMerchantError(400, 'invalid_request')
        self.yushang_gate('open' if yushang_action == 'open' else 'lease', 180 if yushang_action == 'open' else 6000)
        if yushang_action == 'open' and (yushang_key is None or not _YUSHANG_KEY.fullmatch(yushang_key)):
            raise YushangMerchantError(401, 'invalid_key')
        if yushang_action != 'open' and not yushang_token:
            raise YushangMerchantError(401, 'invalid_session')
        with self.yushang_transaction() as yushang_db:
            yushang_now = int(time.time())
            if yushang_action == 'open':
                return self._yushang_open(yushang_db, yushang_now, yushang_client, yushang_key, yushang_takeover)
            yushang_digest = _yushang_digest(yushang_token)
            yushang_session = yushang_merchant_session_customer(yushang_db, yushang_digest, yushang_now)
            yushang_id_value, yushang_exp = yushang_session[0], yushang_session[2]
            yushang_owned = yushang_db.execute('SELECT 1 FROM yushang_merchant_sessions WHERE token_digest=? AND client_id=?',
                                              (yushang_digest,yushang_client)).fetchone()
            if not yushang_owned:
                raise YushangMerchantError(401, 'invalid_session')
            if yushang_action == 'release':
                yushang_db.execute('DELETE FROM yushang_merchant_sessions WHERE token_digest=?', (yushang_digest,))
            else:
                yushang_db.execute('UPDATE yushang_merchant_sessions SET lease_until=? WHERE token_digest=?',
                                   (min(yushang_now+YUSHANG_TTL,yushang_exp) if yushang_exp else yushang_now+YUSHANG_TTL, yushang_digest))
            return {'status':'ok','token':yushang_token,'ttl':YUSHANG_TTL,'expires_at':yushang_exp,'customer_id':yushang_id_value}

    def _yushang_open(self, yushang_db, yushang_now, yushang_client, yushang_key, yushang_takeover):
        yushang_row = yushang_db.execute('''SELECT c.*,p.seats,p.takeover FROM yushang_merchant_customers c
            JOIN yushang_merchant_plans p USING(plan_id) WHERE c.key_digest=?''', (_yushang_digest(yushang_key),)).fetchone()
        if yushang_row is None or yushang_row['status'] == 'revoked':
            raise YushangMerchantError(401, 'invalid_key')
        yushang_state = _yushang_status(yushang_row, yushang_now)
        if yushang_state != 'active':
            raise YushangMerchantError(403, yushang_state)
        yushang_id_value, yushang_exp = yushang_row['customer_id'], yushang_row['expires_at']
        # Preserve just-expired rows briefly for an explicit expired response; allocation counts only live rows.
        yushang_db.execute('DELETE FROM yushang_merchant_sessions WHERE lease_until <= ?', (yushang_now - YUSHANG_TTL,))
        yushang_sessions = yushang_db.execute('''SELECT client_id FROM yushang_merchant_sessions WHERE customer_id=?
            AND lease_until>? ORDER BY opened_at,session_id''', (yushang_id_value,yushang_now)).fetchall()
        yushang_same = any(yushang_session[0] == yushang_client for yushang_session in yushang_sessions)
        yushang_full = bool(yushang_row['seats'] and len(yushang_sessions) >= yushang_row['seats'])
        yushang_db.execute('DELETE FROM yushang_merchant_displaced WHERE blocked_until<=?',(yushang_now,))
        yushang_displaced = yushang_db.execute('SELECT 1 FROM yushang_merchant_displaced WHERE customer_id=? AND client_id=?',
                                             (yushang_id_value,yushang_client)).fetchone() is not None
        if yushang_same or yushang_full or yushang_displaced:
            if not yushang_takeover or not yushang_row['takeover']:
                raise YushangMerchantError(409, 'conflict')
            if yushang_row['last_takeover'] + 30 > yushang_now:
                raise YushangMerchantError(429, 'rate_limited', yushang_row['last_takeover'] + 30)
            if yushang_same or yushang_full:
                yushang_victim = yushang_client if yushang_same else yushang_sessions[0][0]
                yushang_db.execute('DELETE FROM yushang_merchant_sessions WHERE customer_id=? AND client_id=?', (yushang_id_value,yushang_victim))
                if yushang_victim != yushang_client:
                    yushang_db.execute('INSERT OR REPLACE INTO yushang_merchant_displaced VALUES(?,?,?)', (yushang_id_value,yushang_victim,yushang_now+900))
            yushang_db.execute('DELETE FROM yushang_merchant_displaced WHERE customer_id=? AND client_id=?', (yushang_id_value,yushang_client))
            yushang_db.execute('UPDATE yushang_merchant_customers SET last_takeover=? WHERE customer_id=?', (yushang_now,yushang_id_value))
            self._yushang_audit(yushang_db, yushang_now, 'customer', 'takeover', yushang_customer=yushang_id_value)
        # A hard memory/storage ceiling also applies when no commercial seat limit is set.
        if not yushang_row['seats'] and len(yushang_sessions) >= 256 and not yushang_same:
            raise YushangMerchantError(429, 'session_capacity', yushang_now + YUSHANG_TTL)
        yushang_token = 'ats_' + secrets.token_hex(32)
        yushang_life = min(yushang_now + YUSHANG_TTL, yushang_exp) if yushang_exp else yushang_now+YUSHANG_TTL
        yushang_db.execute('''INSERT INTO yushang_merchant_sessions VALUES(?,?,?,?,?,?,?)
            ON CONFLICT(customer_id,client_id) DO UPDATE SET session_id=excluded.session_id,token_digest=excluded.token_digest,
            generation=excluded.generation,opened_at=excluded.opened_at,lease_until=excluded.lease_until''',
                          (yushang_id_value,yushang_client,secrets.token_hex(16),_yushang_digest(yushang_token),
                           yushang_row['generation'],yushang_now,yushang_life))
        return {'status':'ok','token':yushang_token,'ttl':YUSHANG_TTL,'expires_at':yushang_exp,'customer_id':yushang_id_value}

    @contextmanager
    def yushang_business(self, yushang_token, yushang_write=False):
        if not yushang_token:
            raise YushangMerchantError(401, 'invalid_session')
        yushang_digest = _yushang_digest(yushang_token)
        yushang_reserved = False
        try:
            with self.yushang_transaction() as yushang_db:
                yushang_now = int(time.time())
                yushang_row = yushang_merchant_session_customer(yushang_db, yushang_digest, yushang_now)
                yushang_id_value = yushang_row[0]
                if yushang_write and not yushang_row[6]:
                    raise YushangMerchantError(403, 'write_forbidden')
                yushang_minute = yushang_now // 60
                yushang_db.execute('''INSERT INTO yushang_merchant_stats VALUES(?,?,0,0,0,0)
                    ON CONFLICT(customer_id) DO UPDATE SET minute=excluded.minute,used=0 WHERE minute<>excluded.minute''',
                                  (yushang_id_value,yushang_minute))
                yushang_used = yushang_db.execute('SELECT used FROM yushang_merchant_stats WHERE customer_id=?', (yushang_id_value,)).fetchone()[0]
                yushang_error = None
                if yushang_used >= yushang_row[7]:
                    yushang_error = YushangMerchantError(429, 'rate_limited', (yushang_minute+1)*60)
                    yushang_db.execute('UPDATE yushang_merchant_stats SET rate_limited=rate_limited+1 WHERE customer_id=?', (yushang_id_value,))
                else:
                    with self.yushang_parallel_lock:
                        yushang_count = self.yushang_inflight.get(yushang_id_value, 0)
                        if yushang_count >= yushang_row[8]:
                            yushang_error = YushangMerchantError(429, 'parallel_limited', yushang_now+1)
                        else:
                            self.yushang_inflight[yushang_id_value] = yushang_count+1
                            yushang_reserved = True
                    if yushang_reserved:
                        yushang_db.execute('UPDATE yushang_merchant_stats SET used=used+1,accepted=accepted+1 WHERE customer_id=?', (yushang_id_value,))
                    else:
                        yushang_db.execute('UPDATE yushang_merchant_stats SET parallel_limited=parallel_limited+1 WHERE customer_id=?', (yushang_id_value,))
            if yushang_error:
                raise yushang_error
            yield yushang_id_value, yushang_digest
        finally:
            if yushang_reserved:
                with self.yushang_parallel_lock:
                    yushang_left = self.yushang_inflight[yushang_id_value]-1
                    if yushang_left:
                        self.yushang_inflight[yushang_id_value] = yushang_left
                    else:
                        del self.yushang_inflight[yushang_id_value]
