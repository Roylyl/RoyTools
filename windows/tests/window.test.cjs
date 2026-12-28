const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {preferences,restorePage,networkRate}=require('../src/winui.cjs');

test('窗口记住最后一个页面，快速连续跳转后重启仍保留主题与亮屏选择',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'roytools-view-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const store=preferences(folder);
  assert.equal(restorePage(store.read().route),'music');
  const prefs=store.read({theme:'dark',keepAwake:false});
  const writes=['music','proxy','settings/logs','music/playlist/f%2F1'].map(route=>store.write({...prefs,route}));
  await store.flush();await Promise.all(writes);
  const next=preferences(folder).read();
  assert.deepEqual(next,{theme:'dark',keepAwake:false,route:'music/playlist/f%2F1'});
  assert.equal(restorePage(next.route,{playlists:[{id:'f/1'}]}),next.route);
  assert.equal(restorePage(next.route,{playlists:[]}),'music/playlists');
  await fs.writeFile(path.join(folder,'window.json'),'{');
  assert.equal(restorePage(preferences(folder).read().route),'music');
});
test('从代理页重启后仍记住音乐子页，专辑顺序调整不丢失页面',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'roytools-tabs-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const store=preferences(folder);
  await store.write({route:'proxy',musicRoute:'music/album/track1',theme:'system',keepAwake:false});
  const prefs=preferences(folder).read();
  assert.equal(prefs.route,'proxy');
  assert.equal(restorePage(prefs.musicRoute,{albums:[{trackIds:['track2','track1']}]}),'music/album/track1');
  assert.equal(restorePage(prefs.musicRoute,{albums:[]}),'music/albums');
});

test('保存的页面需要有效目标，已失效的曲目、代理组和弹窗不在下次启动时打开',()=>{
  for(const route of ['proxy','proxy/profiles','proxy/lan','music/settings','music/favorites','settings','about/licenses/project']){
    assert.equal(restorePage(route),route);
  }
  assert.equal(restorePage('music/now',{},null,{id:'1'}),'music/now');
  assert.equal(restorePage('music/now',{},null,{}),'music');
  assert.equal(restorePage('music/album/first',{albums:[]}),'music/albums');
  assert.equal(restorePage('music/artist/A',{tracks:[{artist:'B',albumArtist:'A'}]}),'music/artist/A');
  assert.equal(restorePage('proxy/nodes/A',null,{groups:[]}),'proxy/nodes');
  assert.equal(restorePage('proxy/nodes/A',null,{groups:[{name:'A'}]}),'proxy/nodes/A');
  for(const route of ['proxy/confirmation','music/playlist/%','http://example.org',null,123])assert.equal(restorePage(route),'music');
});

test('全机实时上下行独立显示低速、空闲、不可用及不同单位',()=>{
  assert.deepEqual([0,30.5,1024,1024**2*2.5,1024**3,undefined,-1].map(networkRate),
    ['0.0KB/s','30B/s','1.0KB/s','2.50MB/s','1.00GB/s','—','—']);
});

test('未播放、停止播放后仍持续接收网速，桥接退出时清空旧数据',()=>{
  const {EventEmitter}=require('node:events');
  const {PassThrough}=require('node:stream');
  const {SystemMedia}=require('../src/system-media.cjs');
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
  const readings=[];
  const emit=data=>child.stdout.write(JSON.stringify(data)+'\n');
  const bridge=new SystemMedia('fixture',()=>assert.fail('网速不应触发播放控制'),()=>{},{
    spawnImpl:()=>child,restartDelays:[],onSpeed:data=>readings.push(data?data.down:null)
  });
  emit({type:'ready'});
  emit({type:'speed',up:0,down:4096});
  bridge.clear();
  emit({type:'speed',up:1024,down:0});
  child.exitCode=0;
  child.emit('exit');
  bridge.close();
  assert.deepEqual(readings,[4096,0,null]);
});
