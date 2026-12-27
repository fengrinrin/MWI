// Runs in the page context. Messages are observed, never sent or rewritten.
function startSupplyCheck() {
  const singleton = Symbol.for('mwi.supplyCheck.v1');
  if (window[singleton]) return;
  window[singleton] = true;
  const model = createSupplyState();
  const observed = new WeakSet();
  const types = new Set([
    'init_client_data','init_character_data','close_session','new_battle','battle_updated',
    'battle_consumable_ability_updated','items_updated','character_stats_updated',
    'character_updated','character_info_updated','action_type_consumable_slots_updated',
    'actions_updated','action_completed','abilities_updated','all_combat_triggers_updated','combat_triggers_updated'
  ]);
  const gamePath = () => /^\/game\/?$/.test(location.pathname);
  const offlineSelector = '[class*="OfflineProgressModal_modalContainer__"],[class*="OfflineProgressModal_modal__"]';
  const prefix = 'mwi-supply:v1:';
  let socket = null, loaded = false, current = null, config = supplyConfig(), history;
  let pending = false, due = 0, waitUntil = 0, seenOffline = false;
  let scheduled, changed, persistTimer, lastRender, storageProblem = false;
  let suppress = false, prior = null, priorAt = 0;
  let onlyWorse = false, followUntil = 0;
  const lastWarnings = new Map();
  const severity = {risk:1,low:2,empty:3};
  const startupUpdates = new Set(['items_updated','action_completed','new_battle','battle_consumable_ability_updated',
    'action_type_consumable_slots_updated','character_info_updated','character_stats_updated','actions_updated',
    'all_combat_triggers_updated','combat_triggers_updated']);

  function read(key) {
    try { return JSON.parse(localStorage.getItem(prefix + key)); } catch { return null; }
  }
  function write(key, data) {
    try { localStorage.setItem(prefix+key,JSON.stringify(data)); }
    catch { storageProblem = true; }
  }
  function flush() {
    clearTimeout(persistTimer);
    if (history && current?.characterId) write('history:'+current.characterId,history.dump());
  }
  function saveLater() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(flush,700);
  }
  function disconnect() {
    if (loaded) {
      prior = current?.characterId;
      priorAt = Date.now();
      suppress = !pending && !ui.isOpen();
      flush();
    }
    clearTimeout(scheduled);
    clearTimeout(changed);
    changed = null;
    history?.reset();
    history = current = socket = null;
    loaded = pending = false;
    followUntil = 0;
    if (ui.isOpen()) ui.close();
  }

  // Fallback for a cached init_client_data dictionary, a late injection or a competing wrapper.
  // Only read the GamePage component. Never serialize it or traverse arbitrary components.
  function pageComponent() {
    const root = document.querySelector('[class*="GamePage_gamePage__"]');
    if (!root) return null;
    const key = Object.keys(root).find(k=>k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
    let f = key && root[key];
    for (let i=0; f && i<40; i++, f=f.return) {
      const node = f.stateNode;
      if (node?.state?.characterItemMap?.values && node.state.character?.id) return node;
    }
    return null;
  }
  function spriteSource() {
    const el = document.querySelector('svg use[href*="items_sprite."], svg use[*|href*="items_sprite."]');
    const href = el?.getAttribute('href') || el?.getAttribute('xlink:href');
    if (!href) return '';
    try {
      const url = new URL(href,document.baseURI);
      return url.origin===location.origin && /^\/static\/media\/items_sprite\.[\w-]+\.svg$/.test(url.pathname)
        ? url.pathname : '';
    } catch { return ''; }
  }
  function readPage(page) {
    const s = page?.state;
    if (!s || s.isLoading || s.isFullDisconnected || !s.gameConn || s.gameConn.readyState!==1) return;
    if (socket && socket!==s.gameConn && socket.readyState<2) return;
    model.setDetails(s.itemDetailDict,s.actionDetailDict ?? s.actionDetailMaps?.[COMBAT]);
    attach(s.gameConn);
    if (loaded || socket!==s.gameConn) return;
    const data = {
      type:'init_character_data',character:s.character,characterInfo:s.characterInfo,
      characterItems:Array.from(s.characterItemMap.values()),combatUnit:s.combatUnit,
      characterActions:s.characterActions,characterAbilities:Array.from(s.characterAbilityMap?.values?.() || []),
      actionTypeFoodSlotsMap:s.actionTypeFoodSlotsDict, actionTypeDrinkSlotsMap:s.actionTypeDrinkSlotsDict,
      consumableCombatTriggersMap:s.consumableCombatTriggersDict,abilityCombatTriggersMap:s.abilityCombatTriggersDict,
      offlineItems:s.offlineItems,offlineSkills:s.offlineSkills
    };
    // The client state lacks the original message timestamp. No offline sample will be inferred.
    init(data);
    if (s.battlePlayers?.length) receive({type:'new_battle',players:s.battlePlayers,battleId:s.battleId,combatStartTime:s.combatStartTime});
  }

  function makeReport() {
    if (!loaded) return {name:'',cap:null,target:null,rows:[],note:'没有读到在线角色。请先进入游戏角色，若已在线请刷新网页。'};
    const page = pageComponent();
    let t;
    if (page?.state?.character?.id === current.characterId) {
      model.setDetails(page.state.itemDetailDict,page.state.actionDetailDict ?? page.state.actionDetailMaps?.[COMBAT]);
      if (typeof page.props?.t === 'function') t = k=>page.props.t(k);
    }
    current = model.snapshot();
    const report = calculateSupply(current,config,history,t,spriteSource());
    if (storageProblem) report.note += ' 无法写入浏览器存储，设置和样本可能不会保留。';
    return report;
  }
  function display(report) {
    lastWarnings.clear();
    for (const row of report.rows) {
      if (severity[row.status]) lastWarnings.set(row.id,severity[row.status]);
    }
    lastRender = JSON.stringify(report);
    ui.show(report);
  }
  function isReport() {
    return ui.isOpen() && !!document.getElementById('mwi-supply-check')?.shadowRoot?.querySelector('dialog[data-view="report"]');
  }
  function syncReport() {
    if (!isReport() || changed) return;
    changed = setTimeout(()=>{
      changed = null;
      if (!isReport()) return;
      const report = makeReport();
      if (JSON.stringify(report)!==lastRender) display(report);
    },150);
  }
  function manual() {
    if (!loaded) readPage(pageComponent());
    if (loaded) pending = false;
    display(makeReport());
  }
  const ui = createSupplyUI({
    onCheck:manual,
    onSettings() {
      const info = loaded ? (current.name+' · 按此角色保存 · Alt+Shift+B 检查') : '请先登录游戏角色再保存';
      ui.settings(config,info);
    },
    onSave(next) {
      if (!loaded) { manual(); return; }
      config = supplyConfig(next);
      storageProblem = false;
      write('config:'+current.characterId,config);
      manual();
    },
    onClose() { if (loaded) pending=false; }
  });
  // Short local notification beep. Autoplay policies can block it until a user gesture.
  function beep() {
    let audio;
    try {
      audio = new AudioContext();
      if (audio.state !== 'running') { audio.close().catch(()=>{}); return; }
      const osc = audio.createOscillator(), gain = audio.createGain(), time = audio.currentTime;
      osc.frequency.value = 720;
      gain.gain.setValueAtTime(0,time);
      gain.gain.linearRampToValueAtTime(0.07,time+0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001,time+0.25);
      osc.connect(gain); gain.connect(audio.destination);
      osc.onended=()=>audio.close().catch(()=>{});
      osc.start(time); osc.stop(time+0.26);
    } catch { audio?.close().catch(()=>{}); }
  }
  function schedule(delay) {
    clearTimeout(scheduled);
    scheduled = setTimeout(check,delay);
  }
  function offlineVisible() {
    for (const el of document.querySelectorAll(offlineSelector)) {
      if (!el.getClientRects().length) continue;
      if (el.checkVisibility ? el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) :
          getComputedStyle(el).visibility==='visible' && getComputedStyle(el).opacity!=='0') return true;
    }
    return false;
  }
  function check() {
    if (!pending || !loaded || ui.isOpen()) return;
    if (!gamePath() || document.hidden || !document.body) { schedule(600); return; }
    const now = Date.now();
    if (offlineVisible()) { seenOffline=true; schedule(280); return; }
    if (now<due || (!seenOffline && now<waitUntil)) { schedule(150); return; }
    const report = makeReport();
    if (!current.ready || !current.cap) {
      // Do not infer a missing stack from a half-initialized inventory.
      const s=pageComponent()?.state;
      if (s?.character?.id===current.characterId && !s.isLoading) {
        if (!current.ready && s.characterItemMap && s.combatUnit && s.actionTypeFoodSlotsDict && s.actionTypeDrinkSlotsDict) {
          loaded=false;
          history=undefined;
          readPage(pageComponent());
          return;
        }
        if (!current.cap && s.characterInfo?.offlineHourCap) {
          model.update({type:'character_info_updated',characterInfo:s.characterInfo});
          schedule(100); return;
        }
      }
      if (now-due < 7000) { schedule(400); return; }
      if (!current.ready) return;
    }
    if (!current.actionId && !config.idle) { pending=false; return; }
    pending = !current.cap;
    // Suppress repeated results on quick reconnects and late startup updates.
    const alerting = needsSupplyAlert(report,config);
    const worsened = onlyWorse && report.rows.some(row=>
      (row.status!=='risk' || config.conservative) &&
      severity[row.status] > (lastWarnings.get(row.id) || 0));
    const shouldShow = onlyWorse ? worsened : alerting || (config.showAll && !!current.cap);
    if (shouldShow) {
      pending=false;
      display(report);
      if (config.sound && alerting) beep();
    }
    if (!pending && !followUntil) {
      // Late slot, cap or inventory data can turn an already dismissed green report red.
      onlyWorse = true;
      followUntil = now+8000;
    }
  }
  function init(m) {
    const id = m.character?.id;
    if (!id) return;
    const now = Date.now();
    const repeated = loaded && current?.characterId===id;
    const reconnected = !loaded && prior===id && now-priorAt < 90000 && suppress;
    const alreadyChecked = repeated && !pending;
    if (loaded) flush();
    if (!repeated && ui.isOpen()) ui.close();
    model.update(m);
    current=model.snapshot();
    config=supplyConfig(read('config:'+id));
    history=createSupplyHistory({data:read('history:'+id),onChange:saveLater});
    loaded=true;
    prior=null;
    history.observe(m,current);
    if (!repeated) {
      onlyWorse=reconnected;
      if (!reconnected) lastWarnings.clear();
    }
    followUntil=0;
    pending=!alreadyChecked;
    due=now+650;
    seenOffline=false;
    waitUntil=(m.offlineItems?.length || m.offlineSkills?.length) ? now+1800 : due;
    if (pending) schedule(160);
    syncReport();
  }
  function receive(m) {
    if (m.type==='close_session') { disconnect(); return; }
    if (m.type==='init_client_data') { model.update(m); if (loaded) syncReport(); return; }
    if (m.type==='init_character_data') { init(m); return; }
    if (!loaded || m.isGuildBattle) return;
    if (m.type==='battle_updated') { history.observe(m,current); return; }
    if (m.type==='battle_consumable_ability_updated' && !m.consumable) return;
    model.update(m);
    current=model.snapshot();
    history.observe(m,current);
    if (!pending && !ui.isOpen() && Date.now()<followUntil && startupUpdates.has(m.type)) {
      pending=true;
      schedule(90);
    } else if (pending && Date.now()>=due && !document.hidden && Date.now()-due<8000) schedule(25);
    else if (pending && (m.type==='character_info_updated' || m.type==='action_type_consumable_slots_updated')) schedule(50);
    syncReport();
  }
  function attach(ws) {
    if (!ws || observed.has(ws) || typeof ws.addEventListener!=='function') return;
    if (!/^wss:\/\/api\.milkywayidle(?:cn)?\.com\/ws(?:\?|$)/i.test(ws.url)) return;
    if (socket && socket!==ws) disconnect();
    socket=ws;
    observed.add(ws);
    ws.addEventListener('message',event=>{
      if (socket!==ws) return;
      try {
        const raw = event.data;
        if (typeof raw!=='string' || !/^\s*\{/.test(raw)) return;
        const m=JSON.parse(raw);
        if (types.has(m.type)) receive(m);
      } catch { /* malformed or unsupported frames must not interrupt the game */ }
    });
    ws.addEventListener('close',()=>{if (socket===ws) disconnect();});
  }

  try {
    const original = window.WebSocket;
    window.WebSocket = new Proxy(original,{
      construct(target,args,newTarget) {
        const ws=Reflect.construct(target,args,newTarget);
        try { attach(ws); } catch { /* React fallback */ }
        return ws;
      }
    });
  } catch { /* A userscript manager may have locked the constructor. */ }

  // Entry in Settings only. Nothing is inserted into the consumable slots or battle HUD.
  function ensureSettingsButton() {
    const title=document.querySelector('[class*="SettingsPanel_settingsPanel__"] [class*="SettingsPanel_title__"]');
    if (!title || title.querySelector('[data-mwi-supply]')) return;
    const button=document.createElement('button');
    button.type='button';
    button.dataset.mwiSupply='check';
    button.textContent='战备检查';
    button.title='查看本角色战斗补给与设置 (Alt+Shift+B)';
    button.style.cssText='margin-inline-start:12px;background:#363b59;color:#edf0ff;border:1px solid #767da9;border-radius:6px;padding:6px 12px;cursor:pointer;font:600 14px/1.4 "Microsoft YaHei UI",sans-serif;vertical-align:middle';
    button.addEventListener('click',manual);
    title.append(button);
  }
  function tick() {
    if (!gamePath()) {
      if (loaded || socket) disconnect();
      prior=null; suppress=false;
      if (ui.isOpen()) ui.close();
      return;
    }
    if (document.hidden) return;
    if (!loaded) readPage(pageComponent());
    ensureSettingsButton();
  }
  window.addEventListener('keydown',e=>{
    if (!gamePath() || e.repeat || e.code!=='KeyB' || !e.altKey || !e.shiftKey || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    if (!ui.isOpen()) manual();
  },true);
  window.addEventListener('pagehide',flush);
  window.addEventListener('popstate',tick);
  window.navigation?.addEventListener('currententrychange',()=>{if (!gamePath()) tick();});
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden) flush();
    else { tick(); if (pending) schedule(90); }
  });
  setInterval(tick,950);
}
startSupplyCheck();
