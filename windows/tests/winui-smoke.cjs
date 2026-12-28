'use strict';
// Run only the native view with fixture messages. Never launch Electron,
// access the current Windows profile, activate system proxy or play audio.
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {createInterface}=require('node:readline');
const path=require('node:path');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const exe=process.argv[2]||path.join(__dirname,'../build/native/WinUI/RoyTools.UI.exe');
const mock={id:'demo',artist:'测试歌手',title:'测试曲目',album:'示例专辑',duration:180,cover:'example',albumYear:2026};
const catalog={version:'1.0.0',tracks:[mock],playlists:[{id:'p',title:'示例',trackIds:['demo']}],favoriteTrackIds:['demo'],albums:[{title:mock.album,artist:mock.artist,trackIds:['demo']}]};
const proxy={connected:true,status:'connected',activeTakeover:'system',mode:'default',takeover:'system',profileId:'local',profiles:[{id:'local',name:'测试',type:'file'}],groups:[{name:'group',current:'local',selectable:true,nodes:['local']}],nodes:['local'],globalChoices:['group'],selections:{},lan:{enabled:true,port:7890,addresses:['192.0.2.1']},ruleVersion:'3.2.0'};
const snapshot={visible:false,prefs:{theme:'system',route:'music',keepAwake:false},catalog,version:'2.3.4',
  speed:{up:'1.27MB/s',down:'768.4KB/s'},music:{concurrency:3,preload:true,saveWhileListening:true,usage:{},tasks:[{title:'测试',id:'1',kind:'audio',status:'queued',trackId:'demo'}],downloadedIds:['demo']},
  media:mock,queue:{index:0,queue:[{id:'demo',pos:1}],order:'repeatAll'},proxy};
const routes=['proxy','proxy/profiles','proxy/lan','proxy/nodes','proxy/nodes/group','music','music/tracks','music/albums','music/album/demo','music/artist/'+encodeURIComponent(mock.artist),'music/playlists','music/playlist/p','music/favorites','music/settings','music/cache','music/downloads','music/downloaded','music/now','settings','settings/logs','about','about/logs','about/update','about/licenses','about/licenses/project','about/licenses/third-party'];
(async()=>{
  const child=spawn(exe,['--hosted'],{stdio:['pipe','pipe','pipe']});
  const exit=once(child,'exit');
  let failure='',saved=[],started=false;
  const send=msg=>child.stdin.write(JSON.stringify(msg)+'\n');
  child.stderr.on('data',data=>failure+=data.toString('utf8'));
  child.stdin.on('error',()=>{});
  createInterface({input:child.stdout}).on('line',line=>{
    const {id,channel,action,payload}=JSON.parse(line);
    const values={init:snapshot,readLogs:{text:'测试',revision:'1'},coverFile:path.resolve(__dirname,'../../RoyTools-icon.png'),lyrics:'[00:01]一\n[00:02]二',licenses:'示例',serviceStatus:proxy};
    send({id,value:values[action]??null});
    if(channel==='desktop'&&action==='theme')started=true;
    if(action==='save')saved.push(payload.route);
  });
  async function until(check,stage){
    for(let i=0;i<120;i++){
      if(failure||child.exitCode!==null)break;
      if(check())return;
      await delay(75);
    }
    throw Error(stage+' WinUI exit='+child.exitCode+' '+failure);
  }
  try{
    await until(()=>started,'init');
    for(const route of routes) {
      send({event:'navigate',data:route});
      await until(()=>saved.at(-1)===route,route);
      send({event:'speed',data:{up:'21.2KB/s',down:'5.18MB/s'}});
      if(route==='proxy') {
        send({event:'proxy',data:{...proxy,switching:true,routing:true}});
        send({event:'proxy',data:{...proxy,switching:true}});
        send({event:'proxy',data:{...proxy,activeTakeover:'tun',takeover:'tun'}});
        send({event:'proxy',data:{...proxy,waitingForNetwork:true}});
        send({event:'proxy',data:{...proxy,connected:false,reconnecting:true,status:'reconnecting'}});
        send({event:'proxy',data:proxy});
      }
    }
    assert.deepEqual(saved,routes);
    for (const expected of ['music/now','music','music/playlist/p','proxy','music/playlist/p','music']) {
      const previous=saved.length;
      const restore=expected==='music/now'||saved.at(-1)==='proxy';
      send({event:'navigate',data:restore?'music':expected});
      await until(()=>saved.length>previous,'切换栏目');
      assert.equal(saved.at(-1),expected);
    }
    child.stdin.end();
    const [code]=await Promise.race([exit,delay(4000,[-1],{ref:false})]);
    assert.equal(code,0,failure);
    console.log('WinUI '+routes.length+' routes and proxy transitions OK');
  } finally { if(child.exitCode===null)child.kill(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
