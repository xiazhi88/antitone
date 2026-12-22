"""Offline webhook tests; no credentials, external requests or listening sockets."""
from __future__ import annotations

import io
import json
import socket
import ssl
import threading
import unittest
from unittest.mock import patch

import yushang_delivery as yushang_delivery

_YUSHANG_URLS = {
    'wecom': 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=synthetic-only',
    'feishu': 'https://open.feishu.cn/open-apis/bot/v2/hook/synthetic-only',
    'dingtalk': 'https://oapi.dingtalk.com/robot/send?access_token=synthetic-only',
    'custom': 'https://webhook.example.com:443/incoming?secret=synthetic-only',
}
_YUSHANG_ID = 'event:push_001'
_YUSHANG_PUBLIC = '8.8.8.8'


def _yushang_a(yushang_ip):
    return (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', (yushang_ip, 443))


def _yushang_reply(yushang_status, yushang_body, yushang_headers=None):
    yushang_headers = yushang_headers if yushang_headers is not None else (
        b'Content-Length: ' + str(len(yushang_body)).encode() + b'\r\n')
    return f'HTTP/1.1 {yushang_status} Fixture\r\n'.encode() + yushang_headers + b'\r\n' + yushang_body


class YushangDeliveryTests(unittest.TestCase):
    def setUp(self):
        self.yushang_dns = self.yushang_patch(socket, 'getaddrinfo', return_value=[_yushang_a(_YUSHANG_PUBLIC)])
        self.yushang_socket = self.yushang_patch(socket, 'socket')
        self.yushang_tls_ctor = self.yushang_patch(ssl, 'SSLContext')
        self.yushang_raw = self.yushang_socket.return_value
        self.yushang_context = self.yushang_tls_ctor.return_value
        self.yushang_tls = self.yushang_context.wrap_socket.return_value
        self.yushang_tls.makefile.side_effect = lambda *_yushang_args: io.BytesIO(_yushang_reply(204, b''))

    def yushang_patch(self, yushang_object, yushang_name, **yushang_kwargs):
        yushang_mock = patch.object(yushang_object, yushang_name, **yushang_kwargs)
        self.addCleanup(yushang_mock.stop)
        return yushang_mock.start()

    def yushang_send(self, yushang_platform='custom', yushang_status=None, yushang_reply_body=b'', *, yushang_url=None,
                     yushang_body='正文', yushang_title='标题', yushang_kind='alert', yushang_event_id=_YUSHANG_ID):
        if yushang_status is not None:
            self.yushang_tls.makefile.side_effect = lambda *_yushang_args: io.BytesIO(
                _yushang_reply(yushang_status, yushang_reply_body))
        return yushang_delivery.yushang_deliver(yushang_platform, yushang_url or _YUSHANG_URLS[yushang_platform],
                                               yushang_kind, yushang_title, yushang_body, yushang_event_id)

    def yushang_wire(self):
        return b''.join(yushang_call.args[0] for yushang_call in self.yushang_tls.sendall.call_args_list)

    def test_validate_is_offline_and_returns_original(self):
        for yushang_platform, yushang_url in _YUSHANG_URLS.items():
            with self.subTest(platform=yushang_platform):
                self.assertEqual(yushang_delivery.yushang_validate(yushang_platform, yushang_url), yushang_url)
        yushang_url = 'HTTPS://WeBhOoK.ExAmPlE.cOm:443/A%20B?value=AbC%2B'
        self.assertEqual(yushang_delivery.yushang_validate('custom', yushang_url), yushang_url)
        self.yushang_dns.assert_not_called()
        self.yushang_socket.assert_not_called()

    def test_official_domains_paths_and_tokens_are_strict(self):
        for yushang_platform, yushang_url in (
            ('wecom', 'https://qyapi.weixin.qq.com.attacker.example.com/cgi-bin/webhook/send?key=synthetic-only'),
            ('wecom', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key='),
            ('wecom', _YUSHANG_URLS['wecom'] + '&key=another'),
            ('wecom', _YUSHANG_URLS['wecom'].replace('/send?', '/send/?')),
            ('dingtalk', _YUSHANG_URLS['dingtalk'].replace('access_token', 'key')),
            ('dingtalk', _YUSHANG_URLS['dingtalk'].replace('/robot/send', '/robot/get')),
            ('feishu', 'https://open.feishu.cn/open-apis/bot/v2/hook/'),
            ('feishu', _YUSHANG_URLS['feishu'] + '?extra=yes'),
            ('feishu', _YUSHANG_URLS['feishu'].replace('open.feishu.cn', 'open.larksuite.com')),
            ('feishu', _YUSHANG_URLS['feishu'].replace('synthetic-only', 'nested/token')),
            ('custom', 'https://user:private@webhook.example.com/'),
        ):
            with self.subTest(platform=yushang_platform, url=yushang_url):
                with self.assertRaises(ValueError) as yushang_error:
                    yushang_delivery.yushang_validate(yushang_platform, yushang_url)
                self.assertNotIn(yushang_url, str(yushang_error.exception))
                self.assertNotIn('synthetic-only', str(yushang_error.exception))
        self.yushang_dns.assert_not_called()

    def test_static_ssrf_and_malformed_urls_rejected(self):
        for yushang_url in (
            'http://webhook.example.com/', 'https://webhook.example.com:444/', 'https://webhook.example.com:/',
            'https://webhook.example.com/#secret', 'https://webhook.example.com/%0d%0a', 'https://webhook.example.com//other',
            ' https://webhook.example.com/', 'https://webhook.example.com\\@other.example.com/',
            'https://localhost/', 'https://service.local/', 'https://127.0.0.1/', 'https://127.1/',
            'https://2130706433/', 'https://0x7f000001/', 'https://0177.0.0.1/', 'https://100.64.0.1/',
            'https://10.0.0.1/', 'https://169.254.169.254/', 'https://192.0.0.9/', 'https://224.0.0.1/',
            'https://[::1]/', 'https://[fe80::1%25en0]/', 'https://[::ffff:8.8.8.8]/', 'https://[2002:a00:1::]/',
            'https://[2001:db8::1]/', 'https://[3fff::1]/', 'https://[ff02::1]/',
        ):
            with self.subTest(url=yushang_url), self.assertRaises(ValueError):
                yushang_delivery.yushang_validate('custom', yushang_url)
        self.yushang_dns.assert_not_called()
        self.yushang_socket.assert_not_called()

    def test_rejects_mixed_dns_results_before_connecting(self):
        for yushang_records in (
            [_yushang_a(_YUSHANG_PUBLIC), _yushang_a('127.0.0.1')],
            [_yushang_a(_YUSHANG_PUBLIC), (socket.AF_INET6, 1, 6, '', ('::ffff:8.8.8.8', 443, 0, 0))],
            [_yushang_a(_YUSHANG_PUBLIC), (socket.AF_INET6, 1, 6, '', ('2606:4700::1111', 443, 0, 1))],
            [_yushang_a(_YUSHANG_PUBLIC)] * 12 + [_yushang_a('192.168.1.1')],
            [],
        ):
            with self.subTest(records=yushang_records):
                self.yushang_dns.return_value = yushang_records
                self.assertEqual(self.yushang_send()[0], 'failed')
        self.yushang_socket.assert_not_called()

    def test_pins_public_ip_and_uses_original_tls_and_http_host(self):
        self.yushang_dns.side_effect = [[_yushang_a(_YUSHANG_PUBLIC)], [_yushang_a('127.0.0.1')]]
        with patch.dict('os.environ', {'HTTPS_PROXY': 'http://proxy.example.com', 'SSLKEYLOGFILE': 'never-created'}):
            self.assertEqual(self.yushang_send()[0], 'sent')
        self.yushang_dns.assert_called_once_with('webhook.example.com.', 443, socket.AF_UNSPEC, socket.SOCK_STREAM,
                                                  socket.IPPROTO_TCP)
        self.yushang_raw.connect.assert_called_once_with((_YUSHANG_PUBLIC, 443))
        self.yushang_tls_ctor.assert_called_once_with(ssl.PROTOCOL_TLS_CLIENT)
        self.yushang_context.load_default_certs.assert_called_once_with()
        self.yushang_context.wrap_socket.assert_called_once_with(self.yushang_raw, server_hostname='webhook.example.com')
        yushang_wire = self.yushang_wire()
        self.assertIn(b'POST /incoming?secret=synthetic-only HTTP/1.1\r\n', yushang_wire)
        self.assertIn(b'\r\nHost: webhook.example.com\r\n', yushang_wire)
        self.assertIn(b'\r\nIdempotency-Key: event:push_001\r\n', yushang_wire)
        self.assertEqual(json.loads(yushang_wire.split(b'\r\n\r\n', 1)[1]),
                         {'event_id': _YUSHANG_ID, 'kind': 'alert', 'title': '标题', 'body': '正文'})
        self.yushang_tls.close.assert_called()

    def test_literal_ipv6_is_pinned_without_dns(self):
        self.assertEqual(self.yushang_send(yushang_url='https://[2606:4700::1111]/submit')[0], 'sent')
        self.yushang_dns.assert_not_called()
        self.yushang_raw.connect.assert_called_once_with(('2606:4700::1111', 443, 0, 0))
        self.yushang_context.wrap_socket.assert_called_once_with(self.yushang_raw, server_hostname='2606:4700::1111')
        self.assertIn(b'\r\nHost: [2606:4700::1111]\r\n', self.yushang_wire())

    def test_platform_text_format_and_utf8_bounds(self):
        for yushang_platform in ('wecom', 'feishu', 'dingtalk'):
            with self.subTest(platform=yushang_platform):
                self.yushang_tls.sendall.reset_mock()
                yushang_code = b'{"code":0}' if yushang_platform == 'feishu' else b'{"errcode":0}'
                self.assertEqual(self.yushang_send(yushang_platform, 200, yushang_code, yushang_body='快🙂' * 3000)[0], 'sent')
                yushang_headers, yushang_data = self.yushang_wire().split(b'\r\n\r\n', 1)
                self.assertNotIn(b'Idempotency-Key', yushang_headers)
                yushang_document = json.loads(yushang_data)
                if yushang_platform == 'feishu':
                    self.assertEqual(set(yushang_document), {'msg_type', 'content'})
                    self.assertEqual(yushang_document['msg_type'], 'text')
                    yushang_text = yushang_document['content']['text']
                else:
                    self.assertEqual(set(yushang_document), {'msgtype', 'text'})
                    self.assertEqual(yushang_document['msgtype'], 'text')
                    yushang_text = yushang_document['text']['content']
                self.assertTrue(yushang_text.startswith('标题\n\n快🙂') and yushang_text.endswith('…'))
                self.assertLessEqual(len(yushang_text.encode()), 2048)

    def test_sanitizes_links_internal_refs_mentions_and_controls(self):
        yushang_body = ('头条细节\n[来源1](news:article-trace) 普通 [报道](https://user:secret@news.example.com/path(a))\n'
                        '![图](private-reference) [索引][hidden-key] [[hidden-note]] [N04] /v1/news/private-id\n'
                        '[坏]((second-private-path(deep))) [断开](\n private-continuation)\n'
                        '[linkdef]: /sensitive-relative "metadata"\n[网址](javascript:skip-me) news:another-ref story:private\n'
                        '@all ＠everyone <@person> <at user_id="private-at">发给所有人</at> &amp;lt;!channel&amp;gt;\n'
                        'https://leak.example.com {{留存}} data:text/plain,other 10.0.0.12 a&#64;internal.example.com\n'
                        'ht\u200btps://obfuscated.example.com antitone://local-id rss-' + 'b' * 64)
        self.assertEqual(self.yushang_send(yushang_body=yushang_body, yushang_title='标题 @所有人')[0], 'sent')
        yushang_document = json.loads(self.yushang_wire().split(b'\r\n\r\n', 1)[1])
        yushang_text = yushang_document['title'] + '\n' + yushang_document['body']
        self.assertIn('头条细节\n〔来源1〕 普通', yushang_text)
        self.assertIn('留存', yushang_text)
        for yushang_secret in ('https:', 'article-trace', 'private-reference', 'hidden-key', 'hidden-note', 'N04',
                               'private-id', 'second-private-path', 'private-continuation', 'sensitive-relative',
                               'skip-me', 'another-ref', 'story:', '@', '发给所有人', 'private-at', 'channel', '10.0.0.12',
                               'example.com', '\u200b', 'local-id', 'b' * 64):
            self.assertNotIn(yushang_secret, yushang_text)

    def test_confirmed_platform_codes_with_2xx_only(self):
        for yushang_platform, yushang_body in (
            ('wecom', b'{"errcode":0,"errmsg":"ok"}'), ('feishu', b'{"code":0,"msg":"success"}'),
            ('feishu', b'{"StatusCode":0}'), ('feishu', b'{"code":0,"StatusCode":0}'), ('dingtalk', b'{"errcode":0}'),
        ):
            with self.subTest(platform=yushang_platform, body=yushang_body):
                self.assertEqual(self.yushang_send(yushang_platform, 200, yushang_body)[0], 'sent')
                self.assertEqual(self.yushang_send(yushang_platform, 502, yushang_body)[0], 'unknown')
        for yushang_body in (b'', b'{"ok":true}', b'{"errcode":"0"}', b'{"errcode":false}', b'{"errcode":0.0}',
                             b'{"errcode":3}', b'{"errcode":0,"errcode":1}', b'{"errcode":0', b'<html>ok</html>',
                             b'{"errcode":0,"other":NaN}'):
            with self.subTest(body=yushang_body):
                self.assertEqual(self.yushang_send('wecom', 200, yushang_body)[0], 'unknown')
        self.assertEqual(self.yushang_send('feishu', 200, b'{"code":19021,"StatusCode":0}')[0], 'unknown')

    def test_whitelisted_business_failures_and_rate_limits_only(self):
        for yushang_platform, yushang_key, yushang_rate, yushang_failure in (
            ('wecom', 'errcode', 45009, 93000), ('feishu', 'code', 11232, 19021), ('dingtalk', 'errcode', 130101, 310000),
        ):
            for yushang_code, yushang_expected in ((yushang_rate, 'retry'), (yushang_failure, 'failed'),
                                                  (9191919, 'unknown')):
                with self.subTest(platform=yushang_platform, code=yushang_code):
                    yushang_result = self.yushang_send(yushang_platform, 200, json.dumps({yushang_key: yushang_code,
                        'errmsg': 'SECRET https://upstream.example.com'}).encode())
                    self.assertEqual(yushang_result[0], yushang_expected)
                    self.assertNotIn('SECRET', yushang_result[1])
                    self.assertNotIn('https:', yushang_result[1])

    def test_custom_http_success_except_explicit_failure(self):
        for yushang_status, yushang_body, yushang_expected in (
            (204, b'', 'sent'), (202, b'queued', 'sent'), (200, b'{"accepted":true,"code":200}', 'sent'),
            (200, b'{"ok":false}', 'failed'), (200, b'{"success":false}', 'failed'),
            (200, b'{"status":"rejected"}', 'failed'), (200, b'{"error":"sensitive value"}', 'failed'),
            (200, b'{"errcode":42}', 'failed'), (200, b'{"code":400}', 'failed'), (200, b'false', 'failed'),
            (200, b'{"accepted":', 'unknown'), (401, b'{"ok":true}', 'failed'), (408, b'', 'unknown'),
            (429, b'{"ok":true}', 'retry'), (503, b'{"ok":true}', 'unknown'),
        ):
            with self.subTest(status=yushang_status, body=yushang_body):
                self.assertEqual(self.yushang_send('custom', yushang_status, yushang_body)[0], yushang_expected)

    def test_redirect_is_not_followed_or_replayed(self):
        self.yushang_tls.makefile.side_effect = lambda *_yushang_args: io.BytesIO(_yushang_reply(
            307, b'', b'Location: https://127.0.0.1/secret\r\nContent-Length: 0\r\n'))
        self.assertEqual(self.yushang_send()[0], 'unknown')
        self.yushang_dns.assert_called_once()
        self.yushang_raw.connect.assert_called_once()
        self.assertEqual(self.yushang_wire().count(b'POST '), 1)

    def test_retry_only_before_post_and_tls_failures_are_fixed(self):
        self.yushang_raw.connect.side_effect = ConnectionRefusedError('SENSITIVE refused')
        self.assertEqual(self.yushang_send()[0], 'retry')
        self.yushang_raw.connect.side_effect = None
        self.yushang_context.wrap_socket.side_effect = ssl.SSLCertVerificationError('SENSITIVE cert')
        yushang_result = self.yushang_send()
        self.assertEqual(yushang_result[0], 'failed')
        self.assertNotIn('SENSITIVE', yushang_result[1])
        self.yushang_tls.sendall.assert_not_called()
        self.yushang_context.wrap_socket.side_effect = None
        self.yushang_tls.sendall.side_effect = BrokenPipeError('SENSITIVE post')
        yushang_result = self.yushang_send()
        self.assertEqual(yushang_result[0], 'unknown')
        self.assertNotIn('SENSITIVE', yushang_result[1])
        self.yushang_tls.sendall.assert_called_once()

    def test_dns_temporary_failure_is_retry_and_missing_domain_is_failed(self):
        for yushang_errno, yushang_state in ((socket.EAI_AGAIN, 'retry'), (socket.EAI_NONAME, 'failed')):
            self.yushang_dns.side_effect = socket.gaierror(yushang_errno, 'sensitive hostname')
            yushang_result = self.yushang_send()
            self.assertEqual(yushang_result[0], yushang_state)
            self.assertNotIn('sensitive hostname', yushang_result[1])
        self.yushang_socket.assert_not_called()

    def test_dns_deadline_never_later_sends(self):
        yushang_release = threading.Event()
        yushang_done = threading.Event()

        def yushang_blocked(*_yushang_args):
            yushang_release.wait(1)
            yushang_done.set()
            return [_yushang_a(_YUSHANG_PUBLIC)]

        self.yushang_dns.side_effect = yushang_blocked
        try:
            with patch.object(yushang_delivery, '_YUSHANG_TIMEOUT', 0.05):
                self.assertEqual(self.yushang_send()[0], 'retry')
        finally:
            yushang_release.set()
        self.assertTrue(yushang_done.wait(1))
        self.yushang_socket.assert_not_called()

    def test_response_watchdog_interrupts_post_phase_without_replay(self):
        yushang_abort = threading.Event()
        def yushang_shutdown(yushang_socket, yushang_mode):
            self.assertIs(yushang_socket, self.yushang_tls)
            self.assertEqual(yushang_mode, socket.SHUT_RDWR)
            yushang_abort.set()

        def yushang_slow_file(*_yushang_args):
            self.assertTrue(yushang_abort.wait(1))
            raise TimeoutError('sensitive response')

        self.yushang_tls.makefile.side_effect = yushang_slow_file
        with (patch.object(yushang_delivery, '_YUSHANG_TIMEOUT', 0.05),
              patch.object(self.yushang_socket, 'shutdown', side_effect=yushang_shutdown) as yushang_watchdog):
            self.assertEqual(self.yushang_send()[0], 'unknown')
        yushang_watchdog.assert_called_once_with(self.yushang_tls, socket.SHUT_RDWR)
        self.assertEqual(self.yushang_wire().count(b'POST '), 1)

    def test_rejects_oversized_truncated_or_badly_framed_responses(self):
        yushang_limit = yushang_delivery._YUSHANG_RESPONSE_LIMIT
        for yushang_body, yushang_headers in (
            (b'x' * (yushang_limit + 1), b''), (b'x', b'Content-Length: 20000\r\n'),
            (b'{"ok":true}', b'Content-Length: 99\r\n'), (b'{}', b'Content-Encoding: gzip\r\n'),
            (b'{}', b'Content-Length: 2\r\nContent-Length: 0\r\n'),
            (b'{}', b'Content-Length: 2\r\nTransfer-Encoding: chunked\r\n'),
            (b'{}', b'Transfer-Encoding: nonsense\r\n'),
        ):
            with self.subTest(length=len(yushang_body), headers=yushang_headers):
                self.yushang_tls.makefile.side_effect = lambda *_yushang_args: io.BytesIO(
                    _yushang_reply(200, yushang_body, yushang_headers))
                self.assertEqual(self.yushang_send()[0], 'unknown')
        self.yushang_tls.makefile.side_effect = lambda *_yushang_args: io.BytesIO(
            _yushang_reply(200, b'x' * yushang_limit, b''))
        self.assertEqual(self.yushang_send()[0], 'sent')

    def test_response_header_cap_and_chunked_success(self):
        self.yushang_tls.makefile.side_effect = lambda *_yushang_args: io.BytesIO(_yushang_reply(
            200, b'{}', b'X-Untrusted: ' + b'x' * yushang_delivery._YUSHANG_HEADER_LIMIT + b'\r\nContent-Length: 2\r\n'))
        self.assertEqual(self.yushang_send()[0], 'unknown')
        self.yushang_tls.makefile.side_effect = lambda *_yushang_args: io.BytesIO(_yushang_reply(
            200, b'd\r\n{"errcode":0}\r\n0\r\n\r\n', b'Transfer-Encoding: chunked\r\n'))
        self.assertEqual(self.yushang_send('wecom')[0], 'sent')

    def test_rejects_header_injection_and_oversized_input_before_dns(self):
        for yushang_inputs in ({'yushang_event_id': 'event\r\nAuthorization:secret'}, {'yushang_kind': '<at>'},
                               {'yushang_body': 'x' * (yushang_delivery._YUSHANG_INPUT_LIMIT + 1)}):
            self.assertEqual(self.yushang_send(**yushang_inputs)[0], 'failed')
        self.yushang_dns.assert_not_called()
        self.yushang_tls.sendall.assert_not_called()


if __name__ == '__main__':
    unittest.main()
