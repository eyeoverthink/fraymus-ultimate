#!/usr/bin/env python3
"""FRAYMUS local durable Synapse; trusted local operators only, no remote execution."""
import argparse, contextlib, hashlib, json, math, sqlite3, time, uuid
AGENCIES=('KAI','VEX','AUM','NEX','COR')
TYPES=('DATA','CONTROL','EVENT','QUERY')
PRIORITIES={'LOW':0,'MEDIUM':1,'HIGH':2,'CRITICAL':3}
MAX=128*1024
class SynapseError(ValueError): pass
def require(ok,msg):
    if not ok: raise SynapseError(msg)
def encode(x):
    s=json.dumps(x,sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False)
    require(len(s.encode())<=MAX,'JSON payload exceeds limit'); return s
def digest(s): return hashlib.sha256(s.encode()).hexdigest()
def clock(): return time.time_ns()//1_000_000
def uid(): return str(uuid.uuid4())
def valid_uuid(s):
    try:return str(uuid.UUID(s))==s
    except (ValueError,TypeError,AttributeError):return False
def agency(a):require(a in AGENCIES,'unknown agency')
class Bus:
    def __init__(self,path,now=clock):
        self.now=now; self.db=sqlite3.connect(path,timeout=10,isolation_level=None); self.db.row_factory=sqlite3.Row
        self.db.executescript('''PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS packets(id TEXT PRIMARY KEY, packet TEXT NOT NULL, digest TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS deliveries(id TEXT PRIMARY KEY, packet_id TEXT NOT NULL REFERENCES packets(id), recipient TEXT NOT NULL, priority INTEGER NOT NULL, created INTEGER NOT NULL, deadline INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'PENDING', token TEXT, lease INTEGER, attempts INTEGER NOT NULL DEFAULT 0, UNIQUE(packet_id,recipient));
        CREATE INDEX IF NOT EXISTS delivery_queue ON deliveries(recipient,status,priority,created);
        CREATE TABLE IF NOT EXISTS subscriptions(agency TEXT NOT NULL,topic TEXT NOT NULL,PRIMARY KEY(agency,topic));
        CREATE TABLE IF NOT EXISTS state(agency TEXT NOT NULL,key TEXT NOT NULL,revision INTEGER NOT NULL,value TEXT NOT NULL,PRIMARY KEY(agency,key));
        CREATE TABLE IF NOT EXISTS audit(seq INTEGER PRIMARY KEY AUTOINCREMENT,event TEXT NOT NULL,previous TEXT NOT NULL,digest TEXT NOT NULL);
        CREATE TRIGGER IF NOT EXISTS no_packet_update BEFORE UPDATE ON packets BEGIN SELECT RAISE(ABORT,'immutable packet'); END;
        CREATE TRIGGER IF NOT EXISTS no_packet_delete BEFORE DELETE ON packets BEGIN SELECT RAISE(ABORT,'immutable packet'); END;
        CREATE TRIGGER IF NOT EXISTS no_audit_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'immutable audit'); END;
        CREATE TRIGGER IF NOT EXISTS no_audit_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'immutable audit'); END;''')
    def close(self):self.db.close()
    @contextlib.contextmanager
    def tx(self):
        if self.db.in_transaction:
            sp='sp_'+uuid.uuid4().hex
            self.db.execute('SAVEPOINT '+sp)
            try:yield;self.db.execute('RELEASE '+sp)
            except BaseException:
                self.db.execute('ROLLBACK TO '+sp);self.db.execute('RELEASE '+sp);raise
        else:
            self.db.execute('BEGIN IMMEDIATE')
            try:yield;self.db.execute('COMMIT')
            except BaseException:self.db.execute('ROLLBACK');raise
    def log(self,event,**details):
        row=self.db.execute('SELECT digest FROM audit ORDER BY seq DESC LIMIT 1').fetchone();prev=row[0] if row else '0'*64
        data=encode(dict(event=event,timestamp=self.now(),**details));self.db.execute('INSERT INTO audit(event,previous,digest) VALUES(?,?,?)',(data,prev,digest(prev+data)))
    def subscribe(self,recipient,topic):
        agency(recipient); require(isinstance(topic,str) and 0<len(topic)<=128,'invalid topic')
        with self.tx():
            self.db.execute('INSERT OR IGNORE INTO subscriptions VALUES(?,?)',(recipient,topic));self.log('subscribe',agency=recipient,topic=topic)
    def send(self,source,destination,kind,payload,priority='MEDIUM',ttl_ms=60000,correlation_id=None,message_id=None,phi_resonance=0.0):
        agency(source); require(destination in AGENCIES or destination=='BROADCAST','unknown destination');require(kind in TYPES,'unknown packet type');require(priority in PRIORITIES,'unknown priority')
        require(isinstance(payload,dict),'payload must be an object');encode(payload)
        require(type(ttl_ms) is int and 1<=ttl_ms<=86400000,'invalid TTL');require(type(phi_resonance) in (int,float) and math.isfinite(phi_resonance),'invalid phi metadata')
        if destination=='BROADCAST':require(kind=='EVENT' and isinstance(payload.get('topic'),str) and 0<len(payload['topic'])<=128,'broadcast requires EVENT topic')
        mid=uid() if message_id is None else message_id;cid=mid if correlation_id is None else correlation_id;require(valid_uuid(mid) and valid_uuid(cid),'invalid UUID')
        with self.tx():
            old=self.db.execute('SELECT packet,digest FROM packets WHERE id=?',(mid,)).fetchone()
            base=dict(source=source,destination=destination,type=kind,payload=payload,priority=priority,correlation_id=cid,message_id=mid,phi_resonance=phi_resonance,ttl_ms=ttl_ms)
            if old:
                require(digest(old['packet'])==old['digest'],'packet integrity failure');p=json.loads(old['packet']);require(encode({k:p[k] for k in base})==encode(base),'message ID conflict');return p
            now=self.now();p=dict(base,timestamp=now,deadline=now+ttl_ms)
            recipients=[destination] if destination!='BROADCAST' else [r[0] for r in self.db.execute('SELECT agency FROM subscriptions WHERE topic=? ORDER BY agency',(payload['topic'],))]
            raw=encode(p);self.db.execute('INSERT INTO packets VALUES(?,?,?)',(mid,raw,digest(raw)))
            for recipient in recipients:self.db.execute('INSERT INTO deliveries(id,packet_id,recipient,priority,created,deadline) VALUES(?,?,?,?,?,?)',(uid(),mid,recipient,PRIORITIES[priority],now,p['deadline']))
            self.log('send',message_id=mid,recipients=recipients,packet_sha256=digest(raw));return p
    def _sweep(self,now):
        expired=self.db.execute("SELECT id FROM deliveries WHERE status IN ('PENDING','LEASED') AND deadline<=?",(now,)).fetchall()
        for r in expired:
            self.db.execute("UPDATE deliveries SET status='EXPIRED',token=NULL,lease=NULL WHERE id=?",(r[0],));self.log('expire',delivery_id=r[0])
        stale=self.db.execute("SELECT id FROM deliveries WHERE status='LEASED' AND lease<=?",(now,)).fetchall()
        for r in stale:
            self.db.execute("UPDATE deliveries SET status='PENDING',token=NULL,lease=NULL WHERE id=?",(r[0],));self.log('requeue',delivery_id=r[0])
    def claim(self,recipient,lease_ms=30000):
        agency(recipient);require(type(lease_ms) is int and 1<=lease_ms<=300000,'invalid lease')
        with self.tx():
            now=self.now();self._sweep(now)
            r=self.db.execute("SELECT d.*,p.packet,p.digest FROM deliveries d JOIN packets p ON p.id=d.packet_id WHERE recipient=? AND status='PENDING' ORDER BY priority DESC,created,rowid LIMIT 1".replace('created,rowid','created,d.rowid'),(recipient,)).fetchone()
            if not r:return None
            require(digest(r['packet'])==r['digest'],'packet integrity failure');token=uid();until=min(now+lease_ms,r['deadline']);self.db.execute("UPDATE deliveries SET status='LEASED',token=?,lease=?,attempts=attempts+1 WHERE id=?",(token,until,r['id']));self.log('claim',delivery_id=r['id'],recipient=recipient,attempt=r['attempts']+1)
            return dict(delivery_id=r['id'],token=token,lease_until=until,attempt=r['attempts']+1,packet=json.loads(r['packet']))
    def ack(self,recipient,delivery_id,token):
        agency(recipient)
        with self.tx():
            now=self.now();self._sweep(now)
            r=self.db.execute('SELECT * FROM deliveries WHERE id=?',(delivery_id,)).fetchone();require(r and r['recipient']==recipient and r['status']=='LEASED' and r['token']==token,'invalid or expired lease')
            self.db.execute("UPDATE deliveries SET status='ACKED',token=NULL,lease=NULL WHERE id=?",(delivery_id,));self.log('ack',delivery_id=delivery_id,recipient=recipient)
    def reply(self,recipient,delivery_id,token,payload):
        """Atomically publish a correlated DATA reply and acknowledge its request."""
        agency(recipient)
        with self.tx():
            now=self.now();self._sweep(now)
            r=self.db.execute('SELECT d.*,p.packet,p.digest FROM deliveries d JOIN packets p ON p.id=d.packet_id WHERE d.id=?',(delivery_id,)).fetchone()
            require(r and r['recipient']==recipient and r['status']=='LEASED' and r['token']==token,'invalid or expired lease')
            require(digest(r['packet'])==r['digest'],'packet integrity failure');p=json.loads(r['packet']);require(p['type']=='QUERY','reply requires QUERY')
            mid=str(uuid.uuid5(uuid.NAMESPACE_URL,'fraymus:reply:'+p['message_id']+':'+recipient))
            out=self.send(recipient,p['source'],'DATA',payload,correlation_id=p['correlation_id'],message_id=mid)
            self.ack(recipient,delivery_id,token);return out
    def put_state(self,owner,key,value,expected_revision):
        agency(owner);require(isinstance(key,str) and 0<len(key)<=128,'invalid key');require(type(expected_revision) is int and expected_revision>=0,'invalid revision');raw=encode(value)
        with self.tx():
            r=self.db.execute('SELECT revision FROM state WHERE agency=? AND key=?',(owner,key)).fetchone();rev=r[0] if r else 0;require(rev==expected_revision,'state revision conflict')
            self.db.execute('INSERT INTO state VALUES(?,?,?,?) ON CONFLICT(agency,key) DO UPDATE SET revision=excluded.revision,value=excluded.value',(owner,key,rev+1,raw));self.log('state',agency=owner,key=key,revision=rev+1,value_sha256=digest(raw));return rev+1
    def get_state(self,owner,key):
        agency(owner);r=self.db.execute('SELECT revision,value FROM state WHERE agency=? AND key=?',(owner,key)).fetchone();return dict(revision=r[0],value=json.loads(r[1])) if r else None
    def status(self):
        with self.tx():self._sweep(self.now());return dict(agencies=list(AGENCIES),packets=self.db.execute('SELECT count(*) FROM packets').fetchone()[0],deliveries=dict(self.db.execute('SELECT status,count(*) FROM deliveries GROUP BY status')),audit_events=self.db.execute('SELECT count(*) FROM audit').fetchone()[0])
    def verify_audit(self):
        prev='0'*64;count=0
        for r in self.db.execute('SELECT * FROM audit ORDER BY seq'):
            require(r['previous']==prev and r['digest']==digest(prev+r['event']),'audit chain mismatch');prev=r['digest'];count+=1
        return dict(ok=True,events=count,head=prev)

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--db',default='synapse.sqlite3');s=p.add_subparsers(dest='op',required=True)
    for op in ('status','verify_audit'):s.add_parser(op)
    for op in ('send','subscribe','claim','ack','reply','put_state','get_state'):
        a=s.add_parser(op);a.add_argument('args',help='JSON object of named arguments')
    a=p.parse_args();b=Bus(a.db)
    try:print(json.dumps(getattr(b,a.op)(**json.loads(a.args)) if hasattr(a,'args') else getattr(b,a.op)(),indent=2));return 0
    except (ValueError,TypeError,sqlite3.Error) as e:print(json.dumps({'error':str(e)}));return 1
    finally:b.close()
if __name__=='__main__':raise SystemExit(main())
