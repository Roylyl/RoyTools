(() => {
  const api=window.roytools;
  const modes={default:'默认',rule:'规则',music:'音乐',ai:'AI',global:'全局',direct:'直连'};
  const descriptions={
    default:'使用当前订阅或本地配置自带的模式和规则。',
    rule:'按仓库规则分流。需要代理时沿用订阅的出口选择。',
    music:'仅RoyTools音乐模块访问仓库指定的音乐域名时走代理，其余请求直连。',
    ai:'仓库AI清单中的域名和IP网段走代理，其余请求直连。',
    global:'进入RoyTools的流量全部走代理，可在「代理节点」选择全局出口。',
    direct:'进入RoyTools的流量全部直连。'
  };
  const states={off:'未连接',starting:'正在连接',connected:'已连接',stopping:'正在断开',error:'连接失败'};
  const modules={music:'音乐',proxy:'代理',app:'应用'};
  let state, version='', login=false, theme=localStorage.getItem('appearance')||'system', serial=0;
  document.documentElement.dataset.appearance=theme;
  let logModule='app', stopLogWatch, checkMessage='', newRelease, checkingRelease=false, search='', delays=new Map(), testBatch, refreshMeasurements;
  let noticeTimer;
  const desktop=(action,value)=>api.desktop(action,value);
  const part=()=>location.hash.slice(1).split('/');
  const el=(tag,text,cls)=>{
    const node=document.createElement(tag);
    if(text!=null)node.textContent=text;
    if(cls)node.className=cls;
    return node;
  };
  function notify(text) {
    const box=document.querySelector('#desktop-status');
    box.textContent=text;box.hidden=false;clearTimeout(noticeTimer);
    noticeTimer=setTimeout(()=>box.hidden=true,5000);
  }
  function button(label,handler,disabled=false) {
    const b=el('button',label);b.type='button';b.disabled=disabled;
    let busy=false;
    b.addEventListener('click',async()=>{
      if(busy)return;
      busy=true;
      try{
        const pending=handler();
        if(!document.querySelector('dialog[open]'))b.disabled=true;
        await pending;
      }catch(e){notify(errorText(e));}
      finally{busy=false;b.disabled=disabled;}
    });return b;
  }
  function errorText(e){return String(e?.message||e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');}
  function row(label,...items) {
    const line=el('div',null,'setting-row');if(label)line.append(el('span',label));
    const end=el('div',null,'controls');end.append(...items);line.append(end);return line;
  }
  const val=text=>el('span',text,'value');
  const vectors={
    chevron:'m9 5 7 7-7 7',back:'m15 5-7 7 7 7',check:'m4 12 5 5L20 6',
    profiles:'M6 3h8l4 4v14H6ZM14 3v5h4M9 12h6m-6 4h6',
    nodes:'M12 6v5M5 16v-5h14v5M9 2h6v4H9zM2 16h6v5H2zm14 0h6v5h-6z',
    lan:'M2 8a15 15 0 0 1 20 0m-17 4a10 10 0 0 1 14 0m-11 4a5 5 0 0 1 8 0m-4 3v1',
    logs:'M5 3h14v18H5zM8 8h8M8 12h8m-8 4h5',update:'M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5',
    licenses:'M4 4h6l2 2 2-2h6v15h-6l-2 2-2-2H4zM12 6v15'
  };
  function symbol(name){
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
    svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.classList.add('shell-icon');
    path.setAttribute('d',vectors[name]||vectors.chevron);svg.append(path);return svg;
  }
  function card(page,label,...rows) {page.append(el('h2',label));const box=el('div',null,'card desktop-card');box.append(...rows);page.append(box);return box;}
  function link(label,to,detail='',selected=false){
    const a=el('a',null,'setting-row navigation-row');a.href='#'+to;
    const start=el('span',null,'nav-label'),end=el('span',null,'nav-detail'),icon=to.split('/')[1];
    if(vectors[icon])start.append(symbol(icon));
    start.append(label);end.append(val(detail));
    if(selected){
      const mark=symbol('check');mark.removeAttribute('aria-hidden');mark.setAttribute('role','img');mark.setAttribute('aria-label','所选出口');
      end.append(mark);
    }
    end.append(symbol('chevron'));a.append(start,end);return a;
  }
  function select(label,options,value,onchange) {
    const s=el('select');s.setAttribute('aria-label',label);
    for(const [id,name] of Object.entries(options)){const o=el('option',name);o.value=id;s.append(o);}
    s.value=value??'';s.onchange=async()=>{s.disabled=true;try{await onchange(s.value);}catch(e){notify(errorText(e));render();}finally{s.disabled=false;}};return s;
  }
  function segmented(label,options,value,run,disabled=false) {
    const g=el('div',null,'segments');g.setAttribute('role','group');g.setAttribute('aria-label',label);
    for(const [id,name] of Object.entries(options)){const b=button(name,()=>run(id),disabled);b.setAttribute('aria-pressed',String(id===value));g.append(b);}
    return g;
  }
  function toggle(label,value,handler,disabled=false) {
    const b=el('input');b.type='checkbox';b.className='switch';b.role='switch';b.setAttribute('aria-label',label);b.checked=value;b.disabled=disabled;
    b.onchange=async()=>{b.disabled=true;try{await handler(b.checked);}catch(e){b.checked=value;notify(errorText(e));}finally{b.disabled=disabled;}};
    return b;
  }
  const modal=window.showRoyDialog;
  async function op(name,data) {
    const next=await api.proxy(name,data);
    if(next?.status){state=next;render();}
    return next;
  }
  const rate=n=>n>=1048576?(n/1048576).toFixed(2)+'MB/s':((n||0)/1024).toFixed(1)+'KB/s';
  function heading(page,title,up) {
    if(up){const back=el('a',null,'back');back.href='#'+up;back.append(symbol('back'),'返回');page.append(back);}
    page.append(el('h1',title));
  }
  let checkingRules=false, pendingRules=null;
  const ruleButtonLabel=()=>pendingRules?(pendingRules.repair?'修复规则':'更新至')+pendingRules.version:'检查规则更新';
  function ruleUpdateButton(){
    const b=el('button',ruleButtonLabel());b.type='button';b.id='rule-update-check';
    b.onclick=async()=>{
      if(checkingRules)return;
      checkingRules=true;b.setAttribute('aria-busy','true');
      const pageHash=location.hash,initial=document.activeElement,dialog=document.getElementById('desktop-dialog');
      const current=()=>document.getElementById('rule-update-check');
      const inPage=()=>location.hash===pageHash && document.hasFocus() && !document.hidden && !document.querySelector('dialog[open]');
      const focusLostOnRedraw=()=>!b.isConnected && document.activeElement===document.body;
      try{
        const check=pendingRules||await op('checkRules');
        if(!check.available){if(inPage())notify('目前已是最新版本'+check.version);return;}
        pendingRules=check;
        // Keep the result at the entry when another page, window or control now has focus.
        if(!inPage() || (document.activeElement!==initial && !focusLostOnRedraw()))return;
        const accepted=check.repair
          ?await modal('修复本地分流规则'+check.version+'？',[],'本地规则包无法读取，将从RoyTools仓库重新下载当前版本。','修复')
          :await modal('更新分流规则至'+check.version+'？',[],check.notes||'应用后将保留当前出口选择。','更新');
        pendingRules=null;
        if(accepted){await op('updateRules');notify((check.repair?'已修复规则':'已更新至')+check.version);}
      }catch(e){notify(errorText(e));}
      finally{
        checkingRules=false;
        const entry=current();
        if(entry){entry.removeAttribute('aria-busy');entry.textContent=ruleButtonLabel();}
        if(initial===b && inPage() && (focusLostOnRedraw() || dialog.contains(document.activeElement))){
          entry?.focus({preventScroll:true});
        }
      }
    };
    if(checkingRules)b.setAttribute('aria-busy','true');
    return b;
  }
  function proxyHome(page) {
    const s=state, transition=['starting','stopping'].includes(s.status);
    const status=el('div',null,'setting-row');const label=el('div',null,'stack');
    label.append(el('span','代理开关'),val(states[s.status]||s.status));status.append(label);
    const controls=el('div',null,'controls');if(transition)controls.append(el('span',null,'spinner'));
    controls.append(toggle('代理开关',s.connected,on=>op(on?'start':'stop'),transition||(!s.profileId&&!s.connected)));status.append(controls);
    const metrics=el('div',null,'traffic');for(const [id,title] of [['up','上传'],['down','下载']]){
      const group=el('div');const n=el('strong',rate(s[id]));n.id='proxy-'+id;group.append(val(title),n);metrics.append(group);
    }
    const box=card(page,'代理状态',status,row('接管方式',segmented('接管方式',{system:'系统代理',tun:'TUN模式'},s.takeover,takeover=>op('setTakeover',{takeover}),transition||s.connected)),metrics);
    if(s.error)box.append(el('p',s.error,'problem'));else if(!s.profileId)box.append(el('p','导入订阅或配置文件后即可开启代理。','caption'));
    if(s.recoveryPending)box.append(row('系统网络设置',button('重试恢复',()=>op('stop'))));
    card(page,'代理模式',segmented('代理模式',modes,s.mode,mode=>op('setMode',{mode}),transition));page.append(el('p',descriptions[s.mode],'caption'));
    const selected=s.profiles.find(p=>p.id===s.profileId);
    card(page,'配置与连接',link('配置','proxy/profiles',selected?.name||'未导入'),link('代理节点','proxy/nodes',s.connected?s.selectedGroup||'已连接':'连接后可选'),link('局域网共享','proxy/lan',s.lan.enabled?'已开启':'已关闭'));
    card(page,'规则更新',row('本地版本',val(s.ruleVersion||'—')),row('仓库规则',ruleUpdateButton()));
  }
  function profiles(page){
    const selected=state.profiles.find(p=>p.id===state.profileId);
    card(page,'当前配置',row('名称',val(selected?.name||'未导入')),row('来源',val(selected?(selected.type==='url'?'订阅':'本地文件'):'—')));
    const entries=state.profiles.map(p=>row(p.name,...[
      p.id===state.profileId?val('使用中'):button('使用',()=>op('selectProfile',{id:p.id})),
      button('编辑',async()=>{
        const values=await modal('编辑配置',[
          ['name','配置名称',p.name],...(p.type==='url'?[['urlOptional','新订阅地址（留空保留原地址）','','url']]:[])
        ]);
        if(values)await op('editProfile',{id:p.id,name:values.name,url:values.urlOptional||undefined});
      }),
      p.type==='url'?button('更新',()=>op('updateProfiles',{id:p.id})):button('更换文件',()=>op('replaceFile',{id:p.id})),
      button('删除',async()=>{if(await modal('删除配置？',[],'将删除「'+p.name+'」。','删除'))await op('removeProfile',{id:p.id});})
    ]));
    if(entries.length)card(page,'已保存配置',...entries);
    card(page,'管理配置',row('本地文件',button('导入配置文件',()=>op('importFile'))),row('HTTPS订阅',button('添加订阅',async()=>{
      const v=await modal('添加订阅',[['url','订阅地址','','url'],['nameOptional','配置名称（可选）']]);
      if(v){const u=new URL(v.url);if(u.protocol!=='https:')throw Error('请输入HTTPS订阅地址');await op('importUrl',{url:u.href,name:v.nameOptional});}
    })),row('订阅更新',button('更新所有订阅',()=>op('updateProfiles'),!state.profiles.some(p=>p.type==='url'))));
  }
  function nodes(page){
    if(!state.connected){page.append(el('p','连接代理后可选择节点和测试延迟。','caption'));return;}
    const groupName=decodeURIComponent(part()[2]||'');
    const group=state.groups.find(g=>g.name===groupName);
    if(groupName&&!group){page.append(el('p','当前连接中没有此代理组。','caption'));return;}
    const searchBox=el('input');searchBox.type='search';searchBox.placeholder=group?'搜索组内节点':'搜索代理组和节点';searchBox.setAttribute('aria-label',searchBox.placeholder);searchBox.value=search;page.append(searchBox);
    const area=el('div');page.append(area);
    const measure=async list=>{
      if(testBatch)return;
      const batch={};testBatch=batch;fill();
      try{
        let i=0;
        const runner=async()=>{while(testBatch===batch&&i<list.length){
          const node=list[i++];let result;
          try{const ms=await op('latency',{group:groupName,node});result=ms>0?ms+'ms':'失败';}catch{result='失败';}
          if(testBatch!==batch)return;
          delays.set(JSON.stringify([groupName,node]),result);refreshMeasurements?.();
        }};
        await Promise.all(Array.from({length:Math.min(4,list.length)},runner));
      }finally{if(testBatch===batch){testBatch=null;refreshMeasurements?.();}}
    };
    function fill(){
      area.replaceChildren();const match=s=>s.toLowerCase().includes(search.toLowerCase());
      const provider=state.mode==='default', direct=state.mode==='direct';
      const canChoose=name=>!direct && (!provider || state.globalChoices.includes(name));
      const exitLabel=provider?'订阅全局出口':state.mode==='global'?'全局出口':'备用出口';
      if(!group){
        if(provider){
          const choices=state.groups.filter(g=>g.selectable && state.selections[g.name]===g.current).map(g=>g.name+' · '+g.current);
          if(state.selectedGroup)choices.unshift(state.selectedGroup);
          card(area,'代理选择',row('当前选择',val(choices.length>1?'已手动选择'+choices.length+'项':choices[0]||'服务商默认')),
            row('手动选择',button('恢复服务商默认',async()=>{if(await modal('恢复服务商默认选择？'))await op('restoreDefaults');},!Object.keys(state.selections).length)));
        }else if(direct)card(area,'代理选择',row('当前模式',val('直连')));
        else {
          const selection=row(exitLabel,val(state.selectedGroup||'自动'));
          if(state.mode==='global')card(area,'代理选择',selection);
          else card(area,'代理选择',row('节点选择',val('按订阅规则')),selection);
        }
        const gs=state.groups.filter(g=>match(g.name));if(gs.length)card(area,'代理组',...gs.map(g=>link(g.name,'proxy/nodes/'+encodeURIComponent(g.name),g.current||'',!direct&&g.name===state.selectedGroup)));
      }else if(canChoose(group.name)){
        const chosen=state.selectedGroup===group.name;
        card(area,'代理选择',row(exitLabel,chosen?val('已选择'):button('选作'+exitLabel,()=>op('setExit',{group:group.name}))));
      }
      const all=group?.nodes||state.nodes,list=all.filter(match);
      const rows=list.map(n=>{
        const actions=[val(delays.get(JSON.stringify([groupName,n]))||'')];
        if(group?group.selectable:canChoose(n)){
          const chosen=(group?group.current:state.selectedGroup)===n;
          actions.push(chosen?val('已选择'):button('选择',()=>group?op('setNode',{group:group.name,node:n}):op('setExit',{group:n})));
        }
        return row(n,...actions,button('测速',()=>measure([n]),!!testBatch));
      });
      if(!rows.length)rows.push(el('p',all.length?'没有匹配的节点':'暂无可用节点','caption'));
      card(area,group?'组内选择':'节点',row('延迟',button('批量测试',()=>measure(all),!!testBatch||!all.length)),...rows);
    }
    refreshMeasurements=()=>{if(area.isConnected)fill();};searchBox.oninput=()=>{search=searchBox.value;fill();};fill();
  }
  function sharing(page){
    const lan=state.lan;
    card(page,'共享设置',row('允许来自局域网的连接',toggle('允许局域网共享',lan.enabled,enabled=>op('setLan',{enabled,port:lan.port}))),row('固定共享端口',val(String(lan.port)),button('更改',async()=>{
      const v=await modal('固定共享端口',[['port','端口',lan.port,'number']]);if(!v)return;
      const port=Number(v.port);if(!Number.isInteger(port)||port<1||port>65535)throw Error('请输入1至65535之间的端口');
      await op('setLan',{enabled:lan.enabled,port});
    })));
    const listening=state.connected&&lan.enabled&&lan.addresses?.length>0;
    const rows=[row('监听状态',val(listening?'正在监听':'未监听'))];
    if(listening)for(const address of lan.addresses){
      for(const scheme of ['http','socks5']){const raw=String(address).replace(/^\w+:\/\//,'');const url=scheme+'://'+raw+(raw.endsWith(':'+lan.port)?'':':'+lan.port);rows.push(row(scheme.toUpperCase(),val(url),button('复制',async()=>{await api.copy(url);notify('已复制地址');})));}
    }
    card(page,'连接地址',...rows);
  }
  function settings(page){
    const svc=state?.service||'未检测';
    card(page,'外观',row('主题',select('主题',{system:'跟随系统',light:'浅色',dark:'深色'},theme,async v=>{
      await desktop('theme',v);theme=v;document.documentElement.dataset.appearance=v;localStorage.setItem('appearance',v);
    })));
    card(page,'权限',row('代理后台服务',val(svc),button('检查状态',async()=>{await op('serviceStatus');}),button('授权或修复',async()=>{
      if(await modal('注册RoyTools代理服务？',[],'Windows会请求管理员许可，供TUN启动和停止使用。','继续'))await op('installService');
    })));
    card(page,'登录时启动',row('代理自启动',toggle('代理自启动',login,async value=>{login=await desktop('setLogin',value);render();})));
    page.append(el('p','登录后在托盘运行。选择「显示RoyTools」可打开主窗口。','caption'));
    card(page,'诊断',link('日志记录与导出','settings/logs'));
  }
  function logs(page) {
    const pre=el('pre','正在读取…','log-view');
    let revision, timer, epoch=0, disposed=false;
    async function read(){
      const request=++epoch;
      try {
        const result=await desktop('readLogs',{module:logModule,revision});
        if(disposed || request!==epoch || !result)return;
        revision=result.revision;
        pre.textContent=result.text||'暂无日志。';
      }catch(error){if(!disposed && request===epoch){revision=undefined;pre.textContent=errorText(error);}}
    }
    function watch(){
      clearInterval(timer);
      if(!document.hasFocus() || document.hidden)return;
      read();timer=setInterval(read,1000);
    }
    card(page,'运行日志',row('模块',select('日志模块',modules,logModule,value=>{
      logModule=value;revision=undefined;pre.textContent='正在读取…';return read();
    }),button('刷新',read),button('导出',async()=>{if(await desktop('exportLogs',logModule))notify('日志已导出');})),pre,row('本机日志',button('清空所有日志',async()=>{if(await desktop('clearLogs'))await read();})));
    addEventListener('focus',watch);addEventListener('blur',watch);document.addEventListener('visibilitychange',watch);
    stopLogWatch=()=>{
      disposed=true;clearInterval(timer);
      removeEventListener('focus',watch);removeEventListener('blur',watch);document.removeEventListener('visibilitychange',watch);
    };
    watch();
  }
  function about(page) {
    card(page,'应用信息',row('应用版本',val(version)),row('代理核心',val('Mihomo')),row('规则版本',val(state?.ruleVersion||'—')),link('应用更新','about/update'));
    card(page,'诊断',link('日志记录与导出','about/logs'));
    card(page,'开源',row('Roylyl/RoyTools',button('开源项目',()=>desktop('openProject'))),link('开源许可','about/licenses'));
  }
  function update(page){
    const status=el('p',checkingRelease?'正在检查…':checkMessage,'caption');
    const check=button('检查更新',async()=>{
      if(checkingRelease)return;
      checkingRelease=true;newRelease=null;status.textContent='正在检查…';page.querySelector('.release-link')?.remove();
      try{
        const release=await desktop('release');
        newRelease=release.available?release:null;
        checkMessage=release.available?'发现新版本'+release.version:release.hasBuild===false?'发行页暂无Windows安装包。':'目前已是最新版本'+version;
      }catch(e){checkMessage=errorText(e);}
      finally{checkingRelease=false;if(location.hash==='#about/update')render();}
    },checkingRelease);
    const box=card(page,'应用版本',row('当前版本',val(version)),row('GitHub发行页',check,button('打开发行页',()=>desktop('openRelease'))),status);
    if(newRelease){
      const release=newRelease;
      const detail=row('新版发行说明与下载',button('查看Windows'+release.version+'更新',()=>desktop('openRelease',release.tag)));
      detail.classList.add('release-link');box.append(detail);
    }
  }
  function render(){
    if(stopLogWatch){stopLogWatch();stopLogWatch=null;}
    const [tab,sub,group]=part();if(!['proxy','settings','about'].includes(tab))return;
    const page=document.getElementById(tab);page.replaceChildren();const rev=++serial;
    const titles={proxy:'代理',settings:'设置',about:'关于',profiles:'配置',nodes:'代理节点',lan:'局域网共享',logs:'运行日志',licenses:'开源许可',update:'应用更新'};
    const licenseTitles={project:'RoyTools项目许可','third-party':'仓库第三方声明'};
    const title=group?(sub==='licenses'?licenseTitles[group]:decodeURIComponent(group)):null;
    heading(page,title||titles[sub]||titles[tab],sub?(group?tab+'/'+sub:tab):null);
    if(tab==='proxy'){
      if(!state){page.append(el('p','正在读取代理状态…','caption'));return;}
      (sub==='profiles'?profiles:sub==='nodes'?nodes:sub==='lan'?sharing:proxyHome)(page);
    }else if(sub==='logs')logs(page);
    else if(sub==='licenses'){
      if(Object.hasOwn(licenseTitles,group)){
        const pre=el('pre','正在读取…','license-view');page.append(pre);
        desktop('licenses',group).then(v=>{if(rev===serial)pre.textContent=v;}).catch(e=>{if(rev===serial)pre.textContent=errorText(e);});
      }else card(page,'开源许可',link(licenseTitles.project,'about/licenses/project'),link(licenseTitles['third-party'],'about/licenses/third-party'),row('组件与数据来源',button('查看来源',()=>desktop('componentSources'))));
    }
    else if(sub==='update')update(page);
    else if(tab==='settings')settings(page);else about(page);
  }
  let stateKey;
  api.onProxy(s=>{
    if(!s.connected || s.profileId!==state?.profileId){testBatch=null;delays.clear();}
    const {up,down,...settings}=s;
    const key=JSON.stringify(settings);state=s;
    if(stateKey!==key){stateKey=key;render();}
    else for(const id of ['up','down']){const label=document.getElementById('proxy-'+id);if(label)label.textContent=rate(s[id]);}
  });
  api.onCommand(c=>{if(c==='proxy')location.hash='proxy';});
  addEventListener('hashchange',()=>{
    search='';render();
    if(location.hash==='#settings')api.proxy('serviceStatus').catch(e=>notify(errorText(e)));
  });
  Promise.all([api.proxy('state'),desktop('version'),desktop('login'),desktop('theme',theme)]).then(([s,v,l])=>{
    state=s;version=v;login=l;render();return desktop('ready');
  }).catch(e=>notify(errorText(e)));
})();
