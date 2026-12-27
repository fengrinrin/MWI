'use strict';
// Test the built userscript in an empty browser context with NO network access or game account.
const path=require('node:path'), fs=require('node:fs'), assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_DIR || 'playwright');
const bundle=fs.readFileSync(path.join(__dirname,'../../combat-supply-check.user.js'),'utf8');
const itemNames=['star_fruit_gummy','star_fruit_yogurt','spaceberry_donut','ultra_magic_coffee','lucky_coffee','critical_coffee'];
const ids=itemNames.map(v=>'/items/'+v);
const slots=(...keys)=>({'/action_types/combat':keys.map(i=>({itemHrid:ids[i],isActive:false,duration:222e9}))});
const stack=(i,count)=>({itemHrid:ids[i],itemLocationHrid:'/item_locations/inventory',enhancementLevel:0,count});
const stock=[7200,730,3600,226,478,0];
const init=(id,counts=stock)=>({
  type:'init_character_data',character:{id,name:'演示角色 '+id},characterInfo:{offlineHourCap:24},
  characterItems:counts.map((n,i)=>stack(i,n)).filter(i=>i.count>0),
  characterActions:[{actionHrid:'/actions/combat/fly',id:500,ordinal:0,partyID:0}],
  combatUnit:{combatDetails:{combatStats:{drinkSlots:2,foodSlots:2,drinkConcentration:0.1,foodHaste:0}}},
  actionTypeFoodSlotsMap:slots(0,1,2),actionTypeDrinkSlotsMap:slots(3,4,5),
  abilityCombatTriggersMap:{},consumableCombatTriggersMap:{},offlineItems:[],offlineSkills:[],
  user:{ignoredField:'private-placeholder'},chatHistoryByChannelMap:{ignoredField:'private-placeholder'}
});
const many=[9999,9999,9999,9999,9999,9999];
const initialHTML='<meta charset="utf-8"><style>body{background:#12131b;color:white;font-family:sans-serif}</style><div class="GamePage_gamePage__mock"><div id="supplies">消耗品</div></div>';
let checks=0;
function pass(label){console.log('✓ '+label);checks++;}
(async()=>{
  assert(!/\bfetch\s*\(|XMLHttpRequest|\.send\s*\(|sendBeacon|GM_xmlhttpRequest|@require\b/.test(bundle));
  assert(bundle.startsWith('// ==UserScript=='));
  pass('发布包自包含，无主动请求或代发游戏操作');
  const browser=await chromium.launch({headless:true,...(process.env.CHANNEL?{channel:process.env.CHANNEL}:{})});
  try {
    const p=await browser.newPage({viewport:{width:1030,height:805},locale:'zh-CN'});
    const errors=[],requests=[];
    p.setDefaultTimeout(3000);
    p.on('pageerror',err=>errors.push(err.message));
    await p.route('**/*',route=>{
      if (route.request().isNavigationRequest()) return route.fulfill({status:200,contentType:'text/html',body:initialHTML});
      requests.push(route.request().url());
      return route.abort();
    });
    await p.clock.install({time:new Date('2026-10-05T08:00:00Z')});
    await p.clock.pauseAt(new Date('2026-10-05T08:00:02Z'));
    await p.addInitScript({content:'('+setup.toString()+')();\n'+bundle});
    function setup(){
      window.gameReads=0;
      window.WebSocket=class MockWS extends EventTarget {
        static OPEN=1;
        constructor(url){super();this.url=url;this.readyState=1;}
        frame(data){const e=new MessageEvent('message',{data:typeof data==='string'?data:JSON.stringify(data)});this.dispatchEvent(e);this.onmessage?.(e);}
        close(){this.readyState=3;this.dispatchEvent(new Event('close'));}
      };
      // Exercise both a pre-existing wrapper and a non-writable WebSocket constructor.
      if(location.search.includes('prior')) {
        window.firstReads=0;
        window.WebSocket=new Proxy(window.WebSocket,{construct(target,args,ctor){
          const socket=Reflect.construct(target,args,ctor);
          socket.addEventListener('message',()=>firstReads++);
          return socket;
        }});
      }
      if(location.search.includes('locked')) Object.defineProperty(window,'WebSocket',{writable:false});
      window.newSocket=()=>{
        window.ws=new WebSocket('wss://api.'+location.hostname.slice(4)+'/ws?mock');
        window.ws.onmessage=()=>window.gameReads++;
      };
    }
    const goto=async (cn=true)=>{await p.goto('https://www.milkywayidle'+(cn?'cn':'')+'.com/game');await p.evaluate(()=>newSocket());};
    const send=m=>p.evaluate(m=>ws.frame(m),m);
    const step=ms=>p.clock.runFor(ms);
    const host=p.locator('#mwi-supply-check'),dialog=host.locator('dialog');
    const row=i=>host.locator('[data-item="'+ids[i]+'"]');
    const btn=id=>host.locator('[data-action="'+id+'"]').evaluate(el=>el.click());
    const text=()=>host.locator('h2').innerText();
    const hotkey=()=>p.keyboard.press('Alt+Shift+KeyB');
    const none=async()=>assert.equal(await host.count(),0);
    const green=async id=>{
      assert.equal(await host.count(),1,'应自动显示一个绿色报告，角色 '+id);
      assert(await dialog.isVisible());
      assert.match(await text(),/充足/);
      assert((await dialog.innerText()).includes('演示角色 '+id));
      assert.equal(await host.locator('article[data-status="ok"]').count(),6);
    };
    const reconnect=async data=>{
      await p.evaluate(()=>ws.close());
      await step(3000);
      await p.evaluate(()=>newSocket());
      await send(data);
      await step(2200);
    };
    const setting=key=>host.locator('[name="'+key+'"]');
    const toggle=key=>setting(key).evaluate(i=>i.click());
    const offline=()=>p.evaluate(()=>{
      const el=document.createElement('div');
      el.className='OfflineProgressModal_modalContainer__abc';
      el.style.cssText='width:300px;height:160px';
      el.textContent='离线结算';
      document.body.append(el);
    });
    await goto();
    await offline();
    await send({type:'init_client_data',itemDetailMap:{[ids[3]]:{consumableDetail:{cooldownDuration:300e9}}}});
    await send({...init(7),offlineItems:[{itemHrid:ids[1],offlineCount:-230}]});
    await step(2500);
    await none();
    await p.evaluate(()=>document.querySelector('[class*=OfflineProgressModal]').remove());
    await step(410);
    assert.equal(await host.count(),1);assert.equal(await host.locator('article').count(),6);
    assert.equal(await row(5).getAttribute('data-status'),'empty');
    assert.equal(await row(3).getAttribute('data-status'),'low');
    assert.equal(await row(1).getAttribute('data-status'),'risk');
    assert.equal(await row(0).getAttribute('data-status'),'ok');
    assert.match(await row(3).innerText(),/究极魔法咖啡/);
    assert.match(await row(3).innerText(),/补 91/);
    assert.match(await row(1).innerText(),/730/);
    assert.equal(await p.locator('#supplies').innerText(),'消耗品');
    assert(await p.evaluate(()=>ws instanceof WebSocket && WebSocket.OPEN===1 && gameReads===2));
    pass('国服登录等待结算，六槽按当前角色库存检查，不重复扣离线消耗，不改原槽位或页面监听器');
    await p.keyboard.press('Escape');await p.mouse.click(2,2);await step(10000);
    assert(await dialog.isVisible());
    pass('遮罩、Esc 与超时均不会关闭警告');
    const checkLayout=async (view,compact)=>{
      const {width,height}=p.viewportSize(), label=view+' '+width+'×'+height;
      const layout=await dialog.evaluate(d=>{
        const box=d.getBoundingClientRect();
        const font=selector=>getComputedStyle(d.querySelector(selector)).fontSize;
        const controls=[...d.querySelectorAll('footer button')];
        return {
          view:d.dataset.view,
          fits:box.left>=0 && box.top>=0 && box.right<=innerWidth+1 && box.bottom<=innerHeight+1,
          overflow:[d,...d.querySelectorAll('main,article,.option,footer')].some(v=>v.scrollWidth>v.clientWidth+1),
          heading:font('h2'), button:font('footer button'),
          buttonsReachable:controls.length===3 && controls.every(b=>{
            const r=b.getBoundingClientRect();
            return r.height>=44 && d.getRootNode().elementFromPoint(r.x+r.width/2,r.y+r.height/2)===b;
          }),
          fonts:d.dataset.view==='settings'
            ? {option:font('.option b'),help:font('.dim'),input:font('input[type=number]')}
            : {name:font('.name strong'),stock:font('.stock strong'),duration:font('.stock + div strong'),
              gap:font('.gap strong'),basis:font('.name small')}
        };
      });
      assert.equal(layout.view,view,label);
      assert(layout.fits && !layout.overflow,label+' 弹窗越界或横向溢出');
      assert.equal(layout.heading,compact?'16px':'24px',label+' 标题');
      assert.equal(layout.button,compact?'12px':'14px',label+' 按钮');
      if(compact) assert(layout.buttonsReachable,label+' 操作按钮应至少高 44px 且可点按');
      if(view==='settings'){
        assert.deepEqual(layout.fonts,compact ? {option:'13px',help:'11px',input:'16px'}
          : {option:'15px',help:'12px',input:'16px'},label);
      }else{
        assert.deepEqual(layout.fonts,compact
          ? {name:'13px',stock:'13px',duration:'13px',gap:'14px',basis:'11px'}
          : {name:'16px',stock:'16px',duration:'16px',gap:'18px',basis:'12px'},label);
      }
    };
    for(const [width,height,compact] of [[1030,805,false],[320,568,true],[390,844,true],[844,390,true],[691,550,false],[417,702,true]]){
      await p.setViewportSize({width,height});
      await checkLayout('report',compact);
      if(width===1030 && process.env.SAVE_PREVIEW) await p.screenshot({path:path.join(__dirname,'../发布/预警示例.png')});
      await btn('settings');
      await checkLayout('settings',compact);
      await btn('cancel');
    }
    await p.setViewportSize({width:1030,height:805});
    pass('六种视口下报告与设置均无横向溢出，手机横竖屏字号缩小、操作按钮可点按，桌面字号不变');
    await send({type:'items_updated',endCharacterItems:[stack(1,1800),stack(3,500)]});
    await send({type:'action_completed',endCharacterItems:[stack(5,50),stack(5,500)]});
    await step(250);assert.match(await text(),/充足/);
    pass('补货与制作完成自动复算，取最后一条库存');
    await send({type:'character_info_updated',characterInfo:{offlineHourCap:40}});await step(350);
    assert.match(await row(4).innerText(),/补 50/);
    await send({type:'action_type_consumable_slots_updated',actionTypeDrinkSlotsMap:slots(3)});
    await step(200);assert.equal(await row(4).count(),0);
    pass('角色挂机时长升级和更换战斗槽即时生效');
    await btn('ok');await none();
    await send(init(70));await step(2200);assert(await dialog.isVisible());await btn('ok');
    await send(init(70));await step(2200);await none();
    await reconnect(init(70));await none();
    pass('同角色重复初始化与短断线重连不会重复已确认的缺货报告');
    await send(init(71,many));await step(2200);await green(71);await btn('ok');
    await send(init(71,many));await step(2200);await none();
    await reconnect(init(71,many));await none();
    pass('切换角色默认自动显示全绿报告，同一报告短时重连不重复');
    await reconnect(init(71,[9999,9999,9999,9999,9999,0]));
    assert.equal(await row(5).getAttribute('data-status'),'empty');await btn('ok');
    pass('同角色短时重连时从全绿变为耗尽，必须再次预警');
    await p.evaluate(()=>localStorage.setItem('mwi-supply:v1:config:72',
      JSON.stringify({margin:10,sound:false,idle:true,conservative:true})));
    await offline();
    await send({...init(72,many),offlineSkills:[{skillHrid:'/skills/attack',offlineExperience:100}]});
    await step(3000);await none();
    await p.evaluate(()=>{document.querySelector('[class*=OfflineProgressModal]').style.display='none';});
    await step(1500);await green(72);
    assert.match(await dialog.innerText(),/26\.4/);
    await btn('settings');assert(await setting('showAll').isChecked());
    await btn('cancel');await btn('ok');
    await p.evaluate(()=>document.querySelector('[class*=OfflineProgressModal]').remove());
    pass('旧设置缺少 showAll 时默认开启并保留余量，CSS 隐藏的结算窗不阻塞全绿报告');
    await p.reload();await p.evaluate(()=>newSocket());await send(init(72,many));
    await step(2300);await green(72);await btn('ok');
    pass('刷新页面重新进入同一角色，即使全绿也自动弹窗');
    await send({type:'items_updated',endCharacterItems:[stack(3,9998)]});
    await step(400);await none();
    await send({type:'items_updated',endCharacterItems:[stack(3,99)]});
    await step(400);assert.equal(await row(3).getAttribute('data-status'),'low');await btn('ok');
    await send({type:'items_updated',endCharacterItems:[stack(3,98)]});
    await step(400);await none();
    pass('快速关闭绿色报告后，迟到的库存缺口补报一次，同级预警不重复');
    await send(init(8));await step(2200);assert(await dialog.isVisible());
    await btn('settings');await setting('margin').fill('10');
    assert(await setting('showAll').isChecked());
    await toggle('showAll');await toggle('idle');await toggle('conservative');
    await btn('save');assert.match(await dialog.innerText(),/26\.4/);
    await btn('ok');
    assert.equal(await p.evaluate(()=>JSON.parse(localStorage.getItem('mwi-supply:v1:config:8')).showAll),false);
    await send(init(9,many));await step(2200);await green(9);
    assert.doesNotMatch(await dialog.innerText(),/含余量/);
    await btn('ok');
    await send(init(8,many));await step(2500);await none();
    await hotkey();await green(8);assert.match(await dialog.innerText(),/26\.4/);
    await btn('settings');assert(!(await setting('showAll').isChecked()));
    await btn('cancel');await btn('ok');
    await reconnect(init(8,[9999,9999,9999,200,9999,9999]));
    assert.equal(await row(3).getAttribute('data-status'),'low');await btn('ok');
    pass('关闭 showAll 按角色保存，仅不足模式全绿静默，重连转缺货仍提醒');
    await send(init(9,many));await step(2200);await green(9);await btn('ok');
    await hotkey(); assert.match(await text(),/充足/);assert.doesNotMatch(await dialog.innerText(),/含余量/);
    await btn('ok');
    pass('按角色保存安全余量，切角后的自动与手动检查互不干扰');
    await send(init(8));await step(2200);assert.equal(await row(5).getAttribute('data-status'),'empty');await btn('ok');
    await send({...init(10),characterActions:[]});await step(2200);assert(await dialog.isVisible());
    await btn('ok');await send({...init(8),characterActions:[]});await step(2500);await none();
    await send(init(10,many));await step(2200);await green(10);await btn('ok');
    await send(init(8,[100,100,100,500,500,500]));await step(2500);await none();
    pass('默认离开战斗也检查，可关闭非战斗或无记录保守提醒');
    const delayedShortage=async (data,frame)=>{
      await p.evaluate(id=>localStorage.setItem('mwi-supply:v1:config:'+id,
        JSON.stringify({showAll:false})),data.character.id);
      await send(data);await step(1100);await none();
      await send(frame);await step(2200);
      assert.equal(await host.count(),1,'补齐登录数据后应预警，消息 '+frame.type);
      assert.equal(await row(3).getAttribute('data-status'),'low');
      await btn('ok');
      await send(frame);await step(1800);await none();
    };
    await delayedShortage({...init(74,[9999,9999,9999,226,9999,9999]),actionTypeDrinkSlotsMap:slots(4,5)},
      {type:'action_type_consumable_slots_updated',actionTypeDrinkSlotsMap:slots(3,4,5)});
    pass('仅不足模式下战斗槽延迟更新导致短缺时补发一次预警');
    await delayedShortage(init(75,[9999,9999,9999,317,9999,9999]),
      {type:'character_info_updated',characterInfo:{offlineHourCap:26}});
    pass('仅不足模式下挂机上限延迟提升导致短缺时补发一次预警');
    await delayedShortage(init(76,many),{type:'new_battle',battleId:226,
      players:[{character:{id:76},combatConsumables:[{itemHrid:ids[3],count:226}]}]});
    pass('仅不足模式下本人战斗快照延迟出现短缺时补发一次预警');
    await p.evaluate(()=>{
      const sec=document.createElement('div');sec.className='SettingsPanel_settingsPanel__abc';
      const h=document.createElement('h1');h.className='SettingsPanel_title__abc';sec.append(h);document.body.append(sec);
    });
    await step(1000);
    await p.locator('[data-mwi-supply]').evaluate(b=>b.click());assert(await dialog.isVisible());await btn('ok');
    pass('游戏设置中有手动检查入口');
    await send({...init(11),characterItems:undefined});await step(2600);await none();
    await send(init(11));await step(1300);assert(await dialog.isVisible());await btn('ok');
    pass('缺失背包不误判全空，完整快照到达再检查');
    await p.evaluate(()=>{history.pushState(null,'','/characterSelect');ws.close();});
    await step(1100);
    await p.evaluate(()=>{history.pushState(null,'','/game');newSocket();});await send(init(11));await step(920);
    assert(await dialog.isVisible());await btn('ok');
    pass('真正离开角色后，同一角色再次上线仍提醒');
    await send(init(12,many));await step(2200);await green(12);await btn('ok');
    const cons=n=>({itemHrid:ids[1],count:n,itemHash:'12::/item_locations/inventory::'+ids[1]+'::0'});
    await send({type:'new_battle',battleId:19,players:[{character:{id:12},combatConsumables:[cons(9999)]}]});
    for(let i=0;i<4;i++){
      if(i) await step(90000);
      await send({type:'battle_consumable_ability_updated',battleId:19,consumable:cons(9998-i)});
    }
    await step(1200);await hotkey();
    assert.match(await row(1).innerText(),/在线实耗/);assert.match(await row(1).innerText(),/每小时 40/);
    const saved=await p.evaluate(()=>JSON.stringify(localStorage));
    assert(!/private-placeholder|ignoredField|演示角色/.test(saved));
    assert.match(saved,/mwi-supply:v1:history:12/);
    await btn('ok');
    pass('连续战斗实耗统计与本地持久化，不保存角色名、聊天或登录原文');
    await goto(false);
    await send(init(14,many));await step(2200);await green(14);await btn('ok');
    await send('invalid JSON');
    await send({type:'new_battle',players:[{character:{id:51},combatConsumables:[cons(0)]}]});
    await hotkey();assert.match(await text(),/充足/);await btn('ok');
    await send(init(15));await step(1000);assert(await dialog.isVisible());await btn('ok');
    pass('国际服、非 JSON 和队友耗尽不干扰当前角色检查');
    await p.goto('https://www.milkywayidlecn.com/game?locked');await p.evaluate(()=>newSocket());
    await p.evaluate(data=>{
      const root=document.querySelector('[class*=GamePage_gamePage]');
      root['__reactFiber$demo']={return:{stateNode:{props:{t:k=>k==='itemNames./items/critical_coffee'?'本地化咖啡':k},state:{
        gameConn:ws,character:data.character,characterInfo:data.characterInfo,characterItemMap:new Map(data.characterItems.map(i=>[i.itemHrid,i])),
        combatUnit:data.combatUnit,characterActions:data.characterActions,
        actionTypeFoodSlotsDict:data.actionTypeFoodSlotsMap, actionTypeDrinkSlotsDict:data.actionTypeDrinkSlotsMap,
        itemDetailDict:{'/items/ultra_magic_coffee':{consumableDetail:{cooldownDuration:150e9}}}
      }}}};
    },init(16));
    await step(2300);
    assert.match(await row(5).innerText(),/本地化咖啡/);
    assert.match(await row(3).innerText(),/634/);
    await send({type:'items_updated',endCharacterItems:[stack(3,800)]});
    await step(250);
    assert.equal(await row(3).getAttribute('data-status'),'ok');
    pass('错过登录帧时可读取已加载的角色、游戏翻译和缓存物品冷却');
    await p.goto('https://www.milkywayidlecn.com/game?prior');await p.evaluate(()=>newSocket());
    await p.addScriptTag({content:bundle});
    await send(init(17));await step(1200);
    assert.equal(await host.count(),1);
    assert(await p.evaluate(()=>firstReads===1 && gameReads===1));
    await btn('ok');
    await p.evaluate(data=>{const other=new WebSocket('wss://another.invalid/ws');other.frame(data);},init(18));
    await step(1800);await none();
    pass('模拟已有脚本包装、重复注入和无关 WebSocket，不抢消息或重复弹窗');
    await p.evaluate(()=>localStorage.setItem('mwi-supply:v1:config:20',JSON.stringify({showAll:false})));
    await send({...init(20),characterInfo:{},characterItems:many.map((n,i)=>stack(i,i===3?150:n))});
    await step(10000);await none();
    await send({type:'character_info_updated',characterInfo:{offlineHourCap:24}});
    await step(400);assert.equal(await row(3).getAttribute('data-status'),'low');await btn('ok');
    pass('挂机上限延后到达时不猜时长，收到上限才预警');
    await p.evaluate(()=>{localStorage.setItem('mwi-supply:v1:config:21','{');localStorage.setItem('mwi-supply:v1:history:21','{');});
    await send(init(21));await step(1300);assert(await dialog.isVisible());
    await p.evaluate(()=>{Storage.prototype.setItem=()=>{throw new Error('storage unavailable')};});
    await btn('settings');await btn('save');
    assert.match(await dialog.innerText(),/无法写入/);
    pass('本地数据损坏及存储不可用时仍能检查，显示存储失败提示');
    assert.deepEqual(errors,[]);assert.deepEqual(requests,[]);
    pass('整轮浏览器测试无脚本异常或额外资源请求');
    // Isolated offline guide. Never touch the user's clipboard.
    const guide=await browser.newPage({viewport:{width:390,height:800}});
    guide.on('pageerror',err=>errors.push(err.message));
    await guide.addInitScript(()=>{
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}});
    });
    await guide.goto(require('node:url').pathToFileURL(path.join(__dirname,'../发布/安装与使用.html')).href);
    const results=await guide.evaluate(async()=>{
      const copy=document.querySelector('#copy');
      const initial=window.copied;
      copy.click();
      await Promise.resolve();
      navigator.clipboard.writeText=async()=>{throw new Error('clipboard unavailable')};
      copy.click();
      await Promise.resolve();
      const code=document.querySelector('textarea');
      return {initial,text:window.copied,all:code.selectionEnd===code.value.length &&
          code.selectionStart===0 && document.querySelector('#source').open,
        fits:document.documentElement.scrollWidth<=innerWidth,illustrated:document.querySelector('img').naturalWidth>0};
    });
    assert.equal(results.initial,undefined);assert.equal(results.text,bundle);
    assert(results.all && results.fits && results.illustrated);
    assert.deepEqual(errors,[]);
    pass('安装页复制内容逐字匹配；拒绝剪贴板时完整选中，窄屏和预览图片正常');
    console.log('Passed: '+checks);
  } finally {await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
