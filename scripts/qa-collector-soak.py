"""Loopback endurance run. Live polling, no public network access, no production database."""
import json,sys,subprocess,threading,time,tempfile,socket,os,email.utils
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from urllib.request import Request,build_opener,ProxyHandler

class Sim(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path=='/bad' and self.server.cycle%3==0:
            self.send_error(503);return
        seq=self.server.cycle; published=email.utils.formatdate(usegmt=True)
        xml=f'<rss version="2.0"><channel><title>QA</title><item><title>Local test event number {seq}</title><pubDate>{published}</pubDate><link>https://example.org/story/{seq}</link></item></channel></rss>'.encode()
        self.send_response(200);self.send_header('Content-Length',str(len(xml)));self.end_headers();self.wfile.write(xml)
    def log_message(self,*args):pass

def main(seconds):
    home=Path(__file__).resolve().parents[1]
    with tempfile.TemporaryDirectory() as d,ThreadingHTTPServer(('127.0.0.1',0),Sim) as f:
        f.cycle=0;t=threading.Thread(target=f.serve_forever,daemon=True);t.start();temp=Path(d);opener=build_opener(ProxyHandler({}));cfg=temp/'qa.json';cfg.write_text(json.dumps({'sources':[{'name':x,'url':f'http://127.0.0.1:{f.server_port}/{x}','poll_seconds':1} for x in ['good','bad']]}));p=subprocess.Popen([sys.executable,'-B','-u',str(home/'collector/yushang_collector.py'),'--local-only','--port','0','--config',str(cfg),'--db',str(temp/'soak.sqlite3')],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True)
        try:
            endpoint=p.stdout.readline().strip().split()[-1];start=time.monotonic();bad=restored=checks=last=0;errored=False
            sys.path.insert(0,str(home/'collector'))
            from yushang_access import yushang_key_action
            yushang_key=yushang_key_action(temp/'soak.sqlite3',{'action':'create','name':'soak'})['api_key']
            while time.monotonic()-start<seconds:
                f.cycle=int((time.monotonic()-start)//2);time.sleep(1)
                with opener.open(endpoint+'/healthz',timeout=3) as stream:data=json.load(stream)
                with opener.open(Request(endpoint+'/v1/news?limit=300',headers={'X-API-Key':yushang_key}),timeout=3) as stream:rows=json.load(stream)['items']
                if data['sources']['bad']['status']=='error':bad+=1;errored=True
                elif errored and data['sources']['bad']['status']=='ok':restored+=1;errored=False
                checks+=1;assert len(rows)==len(set(r['id'] for r in rows))>=last;last=len(rows)
            print(json.dumps({'seconds':round(time.monotonic()-start,1),'checks':checks,'fault_samples':bad,'recoveries':restored,'unique_rows':last,'test_only':True}))
            assert bad and restored and last>=int(seconds/3)
        finally:p.terminate();p.wait(10);f.shutdown();t.join()
if __name__=='__main__':main(int(sys.argv[1]) if len(sys.argv)>1 else 120)
