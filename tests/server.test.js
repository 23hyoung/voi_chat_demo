import {test} from 'node:test';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';import {once} from 'node:events';
test('room capacity, password, signaling, mute, leave, access control',async()=>{
 const p=spawn(process.execPath,['server.js'],{cwd:new URL('..',import.meta.url),env:{...process.env,PORT:'0',HOST:'127.0.0.1',DEMO_CODE:'test-secret',STUN_URL:''}});let url;
 try{const [line]=await once(p.stdout,'data');url=line.toString().match(/http:\/\/[^\s]+/)[0];
 const call=async(path,data,token,code='test-secret')=>{const r=await fetch(url+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{'x-demo-code':code,...(token?{'x-session':token}:{}),...(data!==undefined?{'content-type':'application/json'}:{})},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,...await r.json()}};
 assert.equal((await call('rooms',undefined,undefined,'bad')).status,401);
 const a=await call('create',{name:'room',nickname:'A',password:'pass'});assert.equal(a.status,200);
 assert.equal((await call('join',{roomId:a.room.id,nickname:'B',password:'wrong'})).status,403);
 const join=nickname=>call('join',{roomId:a.room.id,nickname,password:'pass'});const b=await join('B'),c=await join('C'),d=await join('D');assert.equal(d.peers.length,3);assert.equal((await join('E')).status,409);
 assert.equal((await call('rooms')).rooms[0].count,4);assert.equal((await call('events?after=0',undefined,a.token)).events.length,3);
 assert.equal((await call('signal',{to:a.self.id,signal:{type:'offer',sdp:'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n'}},b.token)).status,400);
 assert.equal((await call('signal',{to:a.self.id,signal:{type:'offer',sdp:'test-sdp'}},b.token)).status,200);
 const got=await call('events?after=3',undefined,a.token);assert.equal(got.events[0].from,b.self.id);assert.equal(got.events[0].signal.sdp,'test-sdp');
 await call('mute',{muted:true},b.token);assert.equal((await call('events?after=4',undefined,a.token)).peers.find(x=>x.id===b.self.id).muted,true);
 await call('leave',{},a.token);assert.equal((await call('rooms')).rooms[0].count,3);assert.equal((await call('events',undefined,a.token)).status,410);
 for(const x of [b,c,d])await call('leave',{},x.token);assert.deepEqual((await call('rooms')).rooms,[]);
 }finally{p.kill();await once(p,'exit')}
});
