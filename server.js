import http from 'node:http';
import {randomBytes, scryptSync, timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';
const PORT=Number(process.env.PORT||3000), HOST=process.env.HOST||'127.0.0.1';
const CODE=process.env.DEMO_CODE||'', TTL=45000, MAX=4;
const rooms=new Map(), sessions=new Map(), attempts=new Map();
const id=()=>randomBytes(16).toString('hex');
const safeEq=(a,b)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y)};
const publicPeer=p=>({id:p.id,name:p.name,muted:p.muted});
const roomInfo=r=>({id:r.id,name:r.name,count:r.peers.size,max:MAX,locked:!!r.hash});
function sendEvent(p,event){p.events.push({...event,seq:++p.seq});if(p.events.length>512)p.events.shift();}
function broadcast(r,event,except){for(const p of r.peers.values())if(p.id!==except)sendEvent(p,event)}
function remove(p){const r=rooms.get(p.room);sessions.delete(p.token);if(!r)return;r.peers.delete(p.id);broadcast(r,{type:'left',id:p.id});if(!r.peers.size)rooms.delete(r.id);}
function sweep(){const now=Date.now();for(const p of sessions.values())if(now-p.seen>TTL)remove(p);for(const [k,v] of attempts)if(v.until<now)attempts.delete(k)}
setInterval(sweep,5000).unref();
function json(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data))}
const fail=(res,status,error)=>json(res,status,{error});
async function body(req){let size=0,parts=[];for await(const c of req){size+=c.length;if(size>65536)throw Object.assign(new Error('요청이 너무 큽니다.'),{status:413});parts.push(c)}let x;try{x=JSON.parse(Buffer.concat(parts).toString()||'{}')}catch{throw Object.assign(new Error('잘못된 JSON'),{status:400})}if(!x||typeof x!=='object'||Array.isArray(x))throw Object.assign(new Error('잘못된 요청'),{status:400});return x}
const str=(x,max)=>typeof x==='string'&&x.length<=max?x:null;
function allowed(req){return !CODE||safeEq(String(req.headers['x-demo-code']||''),CODE)}
function rate(req){const k=String(req.headers['cf-connecting-ip']||req.socket.remoteAddress);let a=attempts.get(k);if(!a||a.until<Date.now()){a={n:0,until:Date.now()+60000};attempts.set(k,a)}return ++a.n<=30}
const assets=new Map([['/',['index.html','text/html; charset=utf-8']],['/app.js',['app.js','text/javascript; charset=utf-8']],['/style.css',['style.css','text/css; charset=utf-8']]]);
const server=http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Permissions-Policy','camera=(), microphone=(self), display-capture=()');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  try{
    const u=new URL(req.url,'http://localhost'),path=u.pathname;
    if(req.method==='GET'&&assets.has(path)){const [file,type]=assets.get(path);res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store'});return res.end(await readFile(new URL('./public/'+file,import.meta.url)))}
    if(req.method==='GET'&&path==='/api/config')return json(res,200,{codeRequired:!!CODE,iceServers:process.env.STUN_URL===''?[]:[{urls:process.env.STUN_URL||'stun:stun.l.google.com:19302'}]});
    if(!path.startsWith('/api/'))return fail(res,404,'Not found');
    if(!allowed(req))return fail(res,401,'공동 테스트 코드를 확인하세요.');
    sweep();
    if(req.method==='GET'&&path==='/api/rooms')return json(res,200,{rooms:[...rooms.values()].map(roomInfo)});
    if(req.method==='POST'&&(path==='/api/create'||path==='/api/join')){
      if(!rate(req))return fail(res,429,'잠시 뒤 다시 시도하세요.');
      const b=await body(req),name=str(b.nickname,24)?.trim(),password=str(b.password??'',100);
      if(!name||password===null)return fail(res,400,'닉네임 또는 비밀번호를 확인하세요.');
      let r;
      if(path==='/api/create'){
        const roomName=str(b.name,60)?.trim();if(!roomName)return fail(res,400,'방 이름을 입력하세요.');if(rooms.size>=50)return fail(res,503,'데모 방 생성 한도에 도달했습니다.');
        const salt=password?randomBytes(16):null;
        r={id:id(),name:roomName,salt,hash:salt?scryptSync(password,salt,32):null,peers:new Map()};rooms.set(r.id,r);
      }else{
        r=rooms.get(b.roomId);if(!r)return fail(res,404,'이미 종료된 방입니다.');
        if(r.hash&&!timingSafeEqual(r.hash,scryptSync(password,r.salt,32)))return fail(res,403,'방 비밀번호가 맞지 않습니다.');
        if(r.peers.size>=MAX)return fail(res,409,'방이 가득 찼습니다.');
      }
      const peers=[...r.peers.values()].map(publicPeer),p={id:id(),token:id()+id(),room:r.id,name,muted:false,seen:Date.now(),seq:0,events:[]};
      broadcast(r,{type:'joined',peer:publicPeer(p)});r.peers.set(p.id,p);sessions.set(p.token,p);
      return json(res,200,{room:roomInfo(r),self:publicPeer(p),token:p.token,peers});
    }
    const p=sessions.get(req.headers['x-session']);if(!p)return fail(res,410,'세션이 종료되었습니다. 다시 입장하세요.');
    const r=rooms.get(p.room);p.seen=Date.now();
    if(req.method==='GET'&&path==='/api/events'){
      const after=Number(u.searchParams.get('after')||0);if(!Number.isSafeInteger(after)||after<0||after>p.seq)return fail(res,400,'잘못된 이벤트 번호');
      if(p.events.length&&after<p.events[0].seq-1)return fail(res,409,'연결 동기화 실패. 다시 입장하세요.');
      p.events=p.events.filter(e=>e.seq>after);return json(res,200,{events:p.events,peers:[...r.peers.values()].map(publicPeer)});
    }
    if(req.method==='POST'&&path==='/api/leave'){remove(p);return json(res,200,{ok:true})}
    if(req.method==='POST'&&path==='/api/mute'){const b=await body(req);if(typeof b.muted!=='boolean')return fail(res,400,'잘못된 상태');p.muted=b.muted;broadcast(r,{type:'muted',id:p.id,muted:p.muted},p.id);return json(res,200,{ok:true})}
    if(req.method==='POST'&&path==='/api/signal'){
      const b=await body(req);if(!sessions.has(p.token))return fail(res,410,'세션 종료');const target=r.peers.get(b.to);if(!target||target===p)return fail(res,404,'상대가 퇴장했습니다.');
      const s=b.signal;
      if(!s||!['offer','answer','ice'].includes(s.type))return fail(res,400,'잘못된 연결 신호');
      if(s.type==='ice'){if(!s.candidate||typeof s.candidate.candidate!=='string'||s.candidate.candidate.length>4096)return fail(res,400,'잘못된 ICE 신호')}
      else if(typeof s.sdp!=='string'||s.sdp.length>50000||/^m=video\s/m.test(s.sdp))return fail(res,400,'음성 전용 연결만 지원합니다.');
      sendEvent(target,{type:'signal',from:p.id,signal:s});return json(res,200,{ok:true});
    }
    return fail(res,404,'Not found');
  }catch(e){if(!res.headersSent)fail(res,e.status||500,e.status?e.message:'서버 오류');else res.end();if(!e.status)console.error(e)}
});
server.listen(PORT,HOST,()=>console.log(`Voice P2P demo: http://${HOST}:${server.address().port}`));
