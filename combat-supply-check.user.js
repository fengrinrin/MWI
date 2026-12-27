// ==UserScript==
// @name         银河奶牛 · 战备检查
// @namespace    local.mwi.supply-check
// @version      1.0.2
// @author       fengrinrin
// @license      MIT
// @homepageURL  https://github.com/fengrinrin/MWI
// @supportURL   https://github.com/fengrinrin/MWI/issues
// @downloadURL  https://raw.githubusercontent.com/fengrinrin/MWI/main/combat-supply-check.user.js
// @updateURL    https://raw.githubusercontent.com/fengrinrin/MWI/main/combat-supply-check.user.js
// @description  每次上线按角色离线时长检查战斗吃喝并弹出报告，可切换为仅缺货提醒。Alt+Shift+B 复查。
// @match        https://www.milkywayidlecn.com/*
// @match        https://www.milkywayidle.com/*
// @run-at       document-start
// @grant        none
// @sandbox      raw
// @inject-into  page
// @noframes
// ==/UserScript==

/*
MIT License

Copyright (c) 2026 fengrinrin

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/

(() => {
'use strict';

// Game data is reduced to the fields this check needs. Never retain a whole login packet.
const COMBAT = '/action_types/combat';
const INV = '/item_locations/inventory';
const validItem = s => typeof s === 'string' && /^\/items\/[a-z0-9_]+$/.test(s);
const numeric = n => typeof n === 'number' && Number.isFinite(n);
const asList = a => Array.isArray(a) ? a : [];
const leaf = s => String(s || '').split('/').pop();
const lookup = (dict, key) => dict?.get?.(key) ?? dict?.[key];
const isCoffee = id => /_coffee$/.test(id);

function supplyConfig(raw) {
  return {
    margin: numeric(raw?.margin) ? Math.min(100, Math.max(0,raw.margin)) : 0,
    showAll: raw?.showAll !== false,
    sound: raw?.sound === true, idle: raw?.idle !== false, conservative: raw?.conservative !== false
  };
}

// These translations only cover the fallback when the game's localized dictionary is unavailable.
// A new item is still selected by its slot and priced in time using the live cooldown.
function supplyName(id, detail, translate) {
  const key = 'itemNames.' + id;
  try {
    const label = translate?.(key);
    if (typeof label === 'string' && label && label !== key && label !== id) return label;
  } catch { /* translation resources still loading */ }
  const words = {
    super:'超级',ultra:'究极',coffee:'咖啡',stamina:'耐力',intelligence:'智力',defense:'防御',
    attack:'攻击',melee:'近战',ranged:'远程',magic:'魔法',wisdom:'经验',lucky:'幸运',
    swiftness:'迅捷',channeling:'吟唱',critical:'暴击',dragonscale:'龙鳞',
    apple:'苹果',orange:'橙子',plum:'李子',peach:'桃子',dragonfruit:'火龙果',starfruit:'杨桃',
    blueberry:'蓝莓',blackberry:'黑莓',strawberry:'草莓',mooberry:'哞莓',marsberry:'火星莓',
    spaceberry:'太空莓',donut:'甜甜圈',cake:'蛋糕',cupcake:'纸杯蛋糕',yogurt:'酸奶',gummy:'软糖'
  };
  const parts = leaf(id).replace(/(star|dragon)_(fruit|scale)/g, '$1$2').split('_');
  return parts.every(p => Object.hasOwn(words,p)) ? parts.map(p => words[p]).join('') : detail?.name || leaf(id);
}

function continuousCoffee(id, triggers) {
  if (!isCoffee(id)) return false;
  if (triggers == null || (Array.isArray(triggers) && !triggers.length)) return true;
  if (!Array.isArray(triggers) || triggers.length !== 1) return false;
  const t = triggers[0];
  return leaf(t?.dependencyHrid) === 'self' && leaf(t?.comparatorHrid) === 'is_inactive'
    && leaf(t?.conditionHrid) === leaf(id).replace(/^(?:ultra|super)_/,'');
}

function supplyInterval(id, kind, detail, stats) {
  const raw = detail?.consumableDetail?.cooldownDuration;
  // cooldownDuration is in nanoseconds. Recovery/buff duration is NOT the cooldown.
  let base = numeric(raw) ? raw / 1e9 : null;
  if (base == null && isCoffee(id)) base = 300;
  if (base == null && /(?:_|\/)(?:donut|cupcake|cake|gummy|yogurt)$/.test(id)) base = 60;
  const boost = (kind === 'drink' ? stats?.drinkConcentration : stats?.foodHaste) ?? 0;
  return base > 0 && numeric(boost) && boost > -1 ? base/(1 + boost) : null;
}

function createSupplyState() {
  const inventory = new Map(), equipment = new Map(), abilities = new Map();
  let characterId = '', name = '', cap = null, stats = null, actions = [], readyItems = false;
  let foodSlots, drinkSlots, triggers = {}, skills = {}, talent = [];
  let details = null, actionDetails = null;

  function setDetails(itemDict, actionDict) {
    if (itemDict) details = itemDict;
    if (actionDict) actionDetails = actionDict;
  }
  function itemUpdate(item) {
    if (!validItem(item?.itemHrid) || !Number.isSafeInteger(item.count) || item.count < 0) return;
    const loc = item.itemLocationHrid;
    if (loc === INV && !item.enhancementLevel) inventory.set(item.itemHrid, item.count);
    else if (loc && loc !== INV && loc.startsWith('/item_locations/')) {
      const key = loc + '|' + item.itemHrid + '|' + (item.enhancementLevel || 0);
      if (item.count > 0) equipment.set(key, [key,item.refinementLevel || 0]);
      else equipment.delete(key);
    }
  }
  function countInBattle(item) {
    if (!validItem(item?.itemHrid) || !Number.isSafeInteger(item.count) || item.count < 0) return;
    if ([item.characterID,item.characterId].some(id=>id != null && String(id)!==String(characterId))) return;
    if (item.itemHash && item.itemHash.includes('::') &&
        item.itemHash !== [characterId,INV,item.itemHrid,0].join('::')) return;
    inventory.set(item.itemHrid,item.count);
  }
  function abilityUpdate(a) {
    if (a?.abilityHrid) abilities.set(a.abilityHrid,[a.abilityHrid, a.level, a.slotIndex ?? a.position ?? a.slot ?? null]);
  }
  function unit(u) {
    stats = u?.combatDetails?.combatStats ?? null;
    talent = asList(u?.combatAbilities).map(a => [a?.abilityHrid, a?.level]);
  }
  function update(m) {
    switch (m.type) {
      case 'init_client_data': setDetails(m.itemDetailMap,m.actionDetailMap); break;
      case 'init_character_data':
        characterId = m.character?.id;
        name = m.character?.name || '';
        cap = m.characterInfo?.offlineHourCap ?? null;
        foodSlots = m.actionTypeFoodSlotsMap;
        drinkSlots = m.actionTypeDrinkSlotsMap;
        triggers = {...m.consumableCombatTriggersMap};
        skills = {...m.abilityCombatTriggersMap};
        actions = asList(m.characterActions).slice();
        inventory.clear(); equipment.clear(); abilities.clear();
        readyItems = Array.isArray(m.characterItems);
        for (const it of asList(m.characterItems)) itemUpdate(it);
        for (const a of asList(m.characterAbilities)) abilityUpdate(a);
        unit(m.combatUnit);
        break;
      case 'character_info_updated':
        if (!m.characterInfo?.characterID || m.characterInfo.characterID===characterId) cap = m.characterInfo?.offlineHourCap ?? cap;
        break;
      case 'character_updated': name = m.character?.name ?? name; break;
      case 'character_stats_updated': if (m.combatUnit) unit(m.combatUnit); break;
      case 'action_completed':
        if (m.endCharacterAction) actions = actions.map(a=>a.id===m.endCharacterAction.id?m.endCharacterAction:a);
        for (const a of asList(m.endCharacterAbilities)) abilityUpdate(a);
        for (const it of asList(m.endCharacterItems)) itemUpdate(it);
        break;
      case 'items_updated': for (const it of asList(m.endCharacterItems)) itemUpdate(it); break;
      case 'abilities_updated': for (const a of asList(m.endCharacterAbilities)) abilityUpdate(a); break;
      case 'action_type_consumable_slots_updated':
        if (m.actionTypeFoodSlotsMap) foodSlots = m.actionTypeFoodSlotsMap;
        if (m.actionTypeDrinkSlotsMap) drinkSlots = m.actionTypeDrinkSlotsMap;
        break;
      case 'all_combat_triggers_updated':
        triggers = {...m.consumableCombatTriggersMap};
        skills = {...m.abilityCombatTriggersMap};
        break;
      case 'combat_triggers_updated':
        if (validItem(m.itemHrid)) triggers[m.itemHrid] = m.combatTriggers;
        if (m.abilityHrid) skills[m.abilityHrid] = m.combatTriggers;
        break;
      case 'actions_updated':
        for (const a of asList(m.endCharacterActions)) {
          actions = actions.filter(prev => prev.id !== a.id);
          if (!a.isDone) actions.push(a);
        }
        actions.sort((a,b)=>Number(!!b.partyID)-Number(!!a.partyID) || a.ordinal-b.ordinal);
        break;
      case 'new_battle': {
        const self = asList(m.players).find(p => p?.character?.id === characterId);
        if (!m.isGuildBattle) for (const it of asList(self?.combatConsumables)) countInBattle(it);
        break;
      }
      case 'battle_consumable_ability_updated':
        if (!m.isGuildBattle && (!m.characterID || m.characterID === characterId) &&
            (!m.characterId || m.characterId === characterId)) countInBattle(m.consumable);
        break;
    }
  }

  function snapshot() {
    const action = actions[0] || {};
    const fight = action.actionHrid?.startsWith('/actions/combat/') ||
      lookup(actionDetails,action.actionHrid)?.type === COMBAT;
    const slots = new Map();
    for (const [kind,map,extra] of [['food',foodSlots,stats?.foodSlots],['drink',drinkSlots,stats?.drinkSlots]]) {
      const entries = lookup(map,COMBAT);
      if (!entries) continue;
      const allowed = 1 + Math.max(0, Math.trunc(extra || 0));
      for (let i = 0; i < allowed && i < 3; i++) {
        const id = entries[i]?.itemHrid;
        // isActive is the cooldown animation flag, not the enabled state.
        if (!validItem(id) || slots.has(id)) continue;
        const detail = lookup(details,id);
        const configured = triggers[id];
        const rules = configured ?? detail?.consumableDetail?.defaultCombatTriggers;
        slots.set(id,{itemHrid:id, kind, detail, count:inventory.get(id) ?? 0,
          cooldownSeconds:supplyInterval(id,kind,detail,stats),
          continuous:continuousCoffee(id,rules) || (Array.isArray(rules) && rules.length===0),
          // An absent or default rule has the same profile on cached and uncached login.
          rules:configured ?? null});
      }
    }
    const items = [...slots.values()];
    const ready = !!(characterId && readyItems && stats && foodSlots && drinkSlots);
    const profile = {
      zone:action.actionHrid, tier:action.difficultyTier || 0,
      equipment:[...equipment.values()].sort(), abilities:[...abilities.values()].sort(),talent,
      skillRules:Object.keys(skills).sort().map(k=>[k,skills[k]]),
      slots:items.map(it=>[it.itemHrid,it.rules,it.cooldownSeconds]),
      haste:stats?.foodHaste || 0, concentration:stats?.drinkConcentration || 0
    };
    return {characterId,name,cap:numeric(cap)&&cap>0 ? cap : null,ready,items,profile,
      actionId:fight ? action.actionHrid : '',actionInstanceId:action.id,partyId:action.partyID ?? 0};
  }
  return {update,snapshot,setDetails};
}

function calculateSupply(ctx, config, history, translate, sprite) {
  const target = ctx.cap ? ctx.cap * (100+config.margin)/100 : null;
  const report = {name:ctx.name,cap:ctx.cap,target,rows:[],note:''};
  if (!ctx.ready) {
    report.note = '角色或背包数据尚未就绪，暂时无法检查。请进入角色，必要时刷新游戏。';
    return report;
  }
  const notes = [];
  if (!ctx.cap) notes.push('尚未读到角色挂机上限，暂时只能判断是否耗尽。');
  if (!ctx.items.length) notes.push('没有在已解锁的战斗槽中找到吃喝。');
  for (const it of ctx.items) {
    const {itemHrid:id,kind,count:stock,cooldownSeconds:cd} = it;
    const sample = !it.continuous && ctx.actionId ? history?.estimate(id,ctx) : null;
    const maxRate = cd > 0 ? 3600/cd : null;
    let rate = null, basis = '', conservative = false;
    if (it.continuous && maxRate) {
      rate = maxRate;
      const boost = Number((ctx.profile.concentration*100).toFixed(3));
      basis = kind==='drink' ? '连续饮用 · 浓度 ' + (boost>=0?'+':'') + boost + '%' : '冷却结束即用 · 已计食物急速';
    } else if (numeric(sample?.rate) && sample.rate>0) {
      rate = Math.min(maxRate ?? Infinity,sample.rate);
      const source = {online:'在线',offline:'离线',combined:'在线及离线'}[sample.source] || '战斗';
      basis = '同配置' + source + '实耗 · ' + sample.uses + ' 次';
    } else if (maxRate) {
      rate = maxRate;
      conservative = true;
      basis = '样本不足 · 按最快每 ' + Number(cd.toFixed(2)) + ' 秒一次';
    } else {
      basis = '缺少冷却或实耗记录';
    }
    const need = target && rate ? Math.ceil(rate * target - 1e-8) : null;
    const gap = need == null ? null : Math.max(0,need-stock);
    const status = !stock ? 'empty' : gap == null ? 'unknown' : !gap ? 'ok' : conservative ? 'risk' : 'low';
    report.rows.push({id,kind,stock,rate,hours:!stock ? 0 : rate ? stock/rate : null,
      name:supplyName(id,it.detail,translate),icon:sprite ? sprite+'#'+leaf(id) : '',
      need,gap,status,basis});
  }
  report.rows.sort((a,b)=>(a.hours ?? Infinity)-(b.hours ?? Infinity));
  if (!ctx.actionId && ctx.items.length) notes.push('当前未在普通战斗中，按已配置的战斗槽估算。');
  report.note = notes.join(' ');
  return report;
}

function needsSupplyAlert(report,config) {
  return report.rows.some(r=>r.status==='empty' || r.status==='low' || (config.conservative && r.status==='risk'));
}
// 每个角色单独创建。只保留配置摘要、物品统计和最近一次单人战斗的库存快照。
function createSupplyHistory(options = {}) {
  const now = options.now || Date.now;
  const notify = () => options.onChange?.();
  const MAX_AGE = 7 * 86400000, MAX_GAP = 120000, MAX_ROWS = 96;
  const validCount = n => Number.isSafeInteger(n) && n >= 0;
  const validName = v => typeof v === 'string' && /^\/items\/[a-z0-9_/-]{1,100}$/i.test(v);
  const validKey = k => typeof k === 'string' && /^[a-f0-9]{16}$/.test(k);
  const time = value => typeof value === 'number' ? value : Date.parse(value);
  const fresh = t => Number.isFinite(t) && t <= now() && now() - t <= MAX_AGE;
  const solo = c => !c.partyId || String(c.partyId) === '0';
  const session = c => c.actionInstanceId == null ? '' : String(c.actionInstanceId);
  const ready = c => c?.ready !== false && c?.characterId != null && c.profile != null &&
    !!c.actionId && Array.isArray(c.items) && c.items.length > 0;
  // 仅用于区分配置。对象字段的排列顺序不影响结果。
  function key(value) {
    const str = JSON.stringify(value, (_, v) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
      return Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]]));
    });
    let a = 0x811c9dc5, b = 0x9e3779b9;
    for (let i = 0; i < str.length; i++) {
      a = Math.imul(a ^ str.charCodeAt(i), 16777619);
      b = Math.imul(b ^ str.charCodeAt(i), 0x5bd1e995);
    }
    return [a, b].map(n => (n >>> 0).toString(16).padStart(8, '0')).join('');
  }
  const base = c => key([String(c.characterId), c.actionId, c.profile,
    c.items.map(i => [i.itemHrid, i.cooldownSeconds])]);
  const instance = c => session(c) ? key([String(c.characterId), c.actionId, session(c)]) : null;
  const cool = i => Number.isFinite(i.cooldownSeconds) && i.cooldownSeconds > 0 ? i.cooldownSeconds : 0;
  const data = options.data?.v === 1 ? options.data : null;
  let rows = Array.isArray(data?.rows) ? data.rows.slice(-MAX_ROWS).filter(r =>
    validKey(r?.profile) && validName(r.item) && fresh(r.at) &&
    validCount(r.uses) && r.uses > 0 && r.seconds > 0 && Number.isFinite(r.seconds) &&
    (r.source === 'online' || r.source === 'offline')
  ).map(({ profile, item, uses, seconds, source, at }) => ({ profile, item, uses, seconds, source, at })) : [];
  let checkpoint = null, live = null, offset = 0;
  const saved = data?.checkpoint;
  if (validKey(saved?.profile) && validKey(saved.instance) && Number.isFinite(saved.at) &&
      Array.isArray(saved.stock) && saved.stock.length <= 6 &&
      saved.stock.every(x => Array.isArray(x) && validName(x[0]) && validCount(x[1]))) {
    checkpoint = { profile: saved.profile, instance: saved.instance, at: saved.at,
      stock: saved.stock.map(([id, n]) => [id, n]) };
  }

  function record(profile, item, uses, seconds, source, at) {
    // 在线数据以约半小时为一组。按实际观察秒数加权，剔除一周以前的记录。
    rows = rows.filter(r => fresh(r.at));
    const prev = source === 'online' && rows.findLast(r =>
      r.profile === profile && r.item === item && r.source === source && r.seconds < 1800);
    if (prev) {
      rows.splice(rows.indexOf(prev), 1);
      uses += prev.uses;
      seconds += prev.seconds;
    }
    rows.push({ profile, item, uses, seconds, source, at });
    if (rows.length > MAX_ROWS) rows.shift();
  }

  function estimate(itemHrid, c) {
    if (!ready(c)) return null;
    const item = c.items.find(x => x.itemHrid === itemHrid);
    if (!item || !cool(item)) return null;
    const single = base(c);
    const same = live && live.base === single && live.session === session(c) &&
      live.party === String(c.partyId || 0) && now() - live.at <= MAX_GAP;
    // 尚未看到组队名单时，不得套用其他队伍的记录。
    const profile = same ? live.profile : solo(c) ? single : null;
    let seconds = 0, uses = 0, source;
    for (let i = rows.length - 1; i >= 0 && seconds < 6 * 3600; i--) {
      const r = rows[i];
      if (r.profile !== profile || r.item !== itemHrid || !fresh(r.at)) continue;
      seconds += r.seconds;
      uses += r.uses;
      source = !source || source === r.source ? r.source : 'combined';
    }
    if (seconds < 180 || uses < 3) return null;
    return { rate: Math.min(3600 / cool(item), 3600 * uses / seconds), seconds, uses, source };
  }

  function init(m, c, at) {
    live = null;
    const prior = checkpoint;
    checkpoint = null; // 一份离线结算只能使用一次
    const login = time(m.currentTimestamp);
    offset = Number.isFinite(login) ? login - at : 0;
    if (!prior) return;
    const start = time(m.character?.lastOfflineTime);
    const end = Math.min(login, time(m.character?.inactiveTime));
    const seconds = (end - start) / 1000;
    if (ready(c) && solo(c) && String(m.character?.id) === String(c.characterId) &&
        instance(c) === prior.instance && base(c) === prior.profile &&
        start - prior.at >= -5000 && start - prior.at <= MAX_GAP &&
        seconds >= 900 && seconds <= MAX_AGE / 1000 && Array.isArray(m.offlineItems)) {
      const stock = new Map(prior.stock);
      for (const item of c.items) {
        const id = item.itemHrid, cd = cool(item);
        if (!cd || !validCount(item.count) || !item.count || !stock.has(id)) continue;
        const reports = m.offlineItems.filter(x => x?.itemHrid === id && !x.enhancementLevel);
        if (reports.length !== 1) continue;
        const uses = -reports[0].offlineCount;
        // 不从背包再扣一遍。净变化不匹配、已经吃空、同物品有多条收支时放弃该样本。
        if (!validCount(uses) || uses === 0 || stock.get(id) - item.count !== uses ||
            uses > Math.floor(seconds / cd) + 1) continue;
        record(prior.profile, id, uses, seconds, 'offline', at);
      }
    }
    notify();
  }

  function discard() {
    live = null;
    if (checkpoint) { checkpoint = null; notify(); }
  }
  function saveCheckpoint(at, force) {
    if (!live.solo || !live.instance) return;
    const serverAt = at + offset;
    if (!force && checkpoint && serverAt - checkpoint.at < 30000) return;
    checkpoint = { profile: live.profile, instance: live.instance, at: serverAt,
      stock: Array.from(live.stock, ([id, item]) => [id, item.n]) };
    notify();
  }

  // 游戏用 availableTime 画物品冷却。冷却重置与库存减少同时出现，才可从下一波快照
  // 补记遗漏的消耗。旧消息没有冷却时间时，只信本人 battle_consumable_ability_updated。
  function observeSlot(slot, x, at, explicit) {
    const until = time(x.availableTime);
    const hasTime = Number.isFinite(until) && until > 0;
    const used = hasTime ? until - slot.cd * 1000 - offset : at;
    const newCooldown = hasTime && (!Number.isFinite(slot.until) || until > slot.until) &&
      used >= slot.seen - 5000 && used <= at + 5000;
    const confirmed = slot.n - x.count === 1 && (newCooldown || (x.availableTime == null && explicit &&
      (!slot.pending || (slot.pending.n === x.count && at - slot.pending.at <= 2500))));
    const elapsed = slot.last === null ? 0 : (used - slot.last) / 1000;
    const sample = confirmed && elapsed > 0 && elapsed + 2 >= slot.cd;
    if (sample) record(live.profile, x.itemHrid, 1, elapsed, 'online', at);
    // 只计算两次本人战斗使用事件之间的间隔，绝不把断线、断粮时间算作有效观察时间。
    slot.n = x.count;
    slot.seen = at;
    slot.until = until;
    slot.pending = null;
    slot.last = confirmed && x.count > 0 && (!elapsed || sample) ? used : null;
    return sample;
  }

  function battle(m, c, at) {
    const players = m.players;
    if (!Array.isArray(players) || !players.length || players.some(p => !p?.character?.id || p.leftCombat)) {
      discard(); return;
    }
    const index = players.findIndex(p => String(p.character.id) === String(c.characterId));
    const supplies = players[index]?.combatConsumables;
    if (!Array.isArray(supplies)) { discard(); return; }
    const single = base(c);
    const alone = solo(c) && players.length === 1;
    const profile = alone ? single : key([single, players.map(p => String(p.character.id)).sort()]);
    const party = String(c.partyId || 0);
    const start = m.combatStartTime || '';
    // 同一动作内可能每波更换 battleId 和 combatStartTime。能确认同一动作实例时沿用计时，
    // 否则需要相同的战斗起点，并且两次观测之间没有长时间静默。
    const continued = live && live.profile === profile && live.session === session(c) &&
      live.party === party && (session(c) || (start && live.start === start)) &&
      at >= live.at && at - live.at <= MAX_GAP;
    const stock = new Map();
    let changed = !continued, sample = false;
    for (const i of c.items) {
      const id = i.itemHrid;
      const slot = supplies.find(x => x?.itemHrid === id);
      if (!validName(id) || !cool(i) || !validCount(slot?.count)) continue;
      const prev = continued && live.stock.get(id);
      if (prev && prev.hash === slot.itemHash) {
        if (prev.n !== slot.count) {
          sample = observeSlot(prev, slot, at, false) || sample;
          changed = true;
        }
        stock.set(id, prev);
      } else {
        changed = true;
        stock.set(id, { n: slot.count, hash: slot.itemHash, cd: cool(i), last: null,
          seen: at, until: time(slot.availableTime) });
      }
    }
    if (!stock.size) { discard(); return; }
    if (!alone && checkpoint) { checkpoint = null; notify(); }
    live = { base: single, profile, solo: alone, instance: instance(c), party, session: session(c),
      at, start, stock, id: m.battleId };
    saveCheckpoint(at, changed);
    if (sample && (!alone || !live.instance)) notify();
  }

  function observe(m, c) {
    if (!m || m.isGuildBattle) return;
    const at = now();
    if (m.type === 'init_character_data') { init(m, c, at); return; }
    if (!ready(c)) { if (live) discard(); return; }
    if (m.type === 'new_battle') { battle(m, c, at); return; }
    if (!live) return;
    if (at < live.at || at - live.at > MAX_GAP || live.session !== session(c) ||
        live.party !== String(c.partyId || 0) ||
        (m.type !== 'battle_updated' && live.base !== base(c))) {
      discard(); return;
    }
    if (m.battleId != null && live.id != null && m.battleId !== live.id) return;
    if (m.type === 'battle_updated') {
      if (Object.values(m.pMap || {}).some(p => p?.leftCombat)) { discard(); return; }
      live.at = at;
      saveCheckpoint(at, false);
      return;
    }
    if (m.type === 'items_updated' || m.type === 'action_completed') {
      // 背包变更本身永远不算消耗。允许背包更新略早于同一次战斗事件到达。
      if (!Array.isArray(m.endCharacterItems)) return;
      let changed = false;
      for (const x of m.endCharacterItems) {
        const slot = live.stock.get(x?.itemHrid);
        if (!slot || x.itemLocationHrid !== '/item_locations/inventory' || x.enhancementLevel ||
            !validCount(x.count) || slot.n === x.count) continue;
        if (slot.n - x.count === 1) {
          slot.pending = { n: x.count, at };
        } else {
          slot.n = x.count;
          slot.last = slot.pending = null;
          slot.seen = at;
          changed = true;
        }
      }
      if (changed) saveCheckpoint(at, true);
      return;
    }
    const x = m.consumable;
    if (m.type !== 'battle_consumable_ability_updated' || !x || !validCount(x.count)) return;
    const slot = live.stock.get(x.itemHrid);
    if (!slot || (x.itemHash != null && x.itemHash !== slot.hash) ||
        [m.characterId, m.characterID, x.characterId, x.characterID]
          .some(v => v != null && String(v) !== String(c.characterId)) ||
        slot.n === x.count) return;
    live.at = at;
    const sample = observeSlot(slot, x, at, true);
    saveCheckpoint(at, true);
    if (sample && (!live.solo || !live.instance)) notify();
  }

  return {
    observe, estimate,
    dump: () => ({ v: 1, rows: rows.filter(r => fresh(r.at)), checkpoint }),
    reset: () => { live = null; }
  };
}
// The host exists only while a dialog is open. All dynamic text is inserted as text nodes.
function createSupplyUI(handlers) {
  const css = `
    :host {all:initial!important;color-scheme:dark!important;position:fixed!important}
    :host([data-overlay]) {display:block!important;position:fixed!important;inset:0!important;
      background:rgba(5,6,13,.78)!important;z-index:2147483647!important}
    * {box-sizing:border-box}
    dialog {
      --text:#f3f3fe; --dim:#b3b6ce; --line:#37394e; --pane:#191a28; --settings:#bcc7ff;
      --low:#ff9189; --risk:#ffc679; --ok:#84e3be; --unknown:#c9cbe2; --tone:var(--unknown);
      color:var(--text); background:var(--pane); border:1px solid #434761;
      box-shadow:0 20px 72px #03030b80; border-radius:17px; padding:0; margin:auto;
      text-align:left; position:fixed; inset:0; overflow:hidden; z-index:2147483647;
      font:14px/1.45 "Segoe UI","Microsoft YaHei UI","PingFang SC",system-ui,sans-serif;
      font-variant-numeric:tabular-nums; overflow-wrap:anywhere;
      width:min(838px,calc(100vw - 32px)); max-width:none; max-height:calc(100vh - 40px);
      max-height:calc(100dvh - 40px);
    }
    dialog[open] {display:flex;flex-direction:column}
    dialog::backdrop {background:rgba(5,6,13,.74);backdrop-filter:blur(2px)}
    dialog[data-view="settings"] {width:min(535px,calc(100vw - 32px))}
    h2,p {margin:0}
    h2 {font-size:24px;line-height:1.35;letter-spacing:.02em;font-weight:700}
    header:focus {outline:none}
    header {display:flex;flex:none;gap:16px;padding:23px 25px 20px;align-items:center;
      border-top:4px solid var(--tone);background:linear-gradient(115deg, var(--wash,#2c3048),#202131)}
    header p {margin-top:5px;color:#d6d8ed}
    .mark {display:grid;place-items:center;width:52px;height:52px;flex:none;border-radius:14px;
      color:var(--tone);background:#11121d59}
    .head-text {min-width:0;flex:1}
    .head-text p {display:flex;gap:4px 16px;flex-wrap:wrap}
    .head-text span {max-width:100%}
    .character {overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .count {font-weight:600;color:var(--tone);text-align:right}
    main {overflow-y:auto;min-height:0;overscroll-behavior:contain;scrollbar-color:#515575 transparent}
    .grid {display:grid;grid-template-columns:minmax(0,2.3fr) minmax(0,1.4fr) minmax(0,1.1fr) minmax(0,.9fr);
      gap:15px;align-items:center;text-align:right}
    .grid>:first-child {text-align:left}
    .labels {color:var(--dim);padding:10px 25px;background:#222438;position:sticky;top:0;
      font-size:13px;border-bottom:1px solid var(--line)}
    .item {padding:15px 25px;min-height:78px}
    .item+.item {border-top:1px solid var(--line)}
    .item[data-status="empty"],.item[data-status="low"] {--ink:var(--low)}
    .item[data-status="risk"] {--ink:var(--risk)}
    .item[data-status="ok"] {--ink:var(--ok)}
    .name {display:flex;gap:13px;align-items:center;min-width:0}
    .icon {width:42px;height:42px;border:1px solid #414562;display:grid;place-items:center;
      background:#2b2e48;flex:none;color:#bec8ff;border-radius:9px}
    .item strong {font-size:16px;font-weight:600}
    .item small,.dim {display:block;color:var(--dim);font-size:12px;margin-top:3px}
    .stock {max-width:154px;width:100%;justify-self:end}
    .stock span {color:var(--dim)}
    .track {margin:8px 0 3px;border-radius:6px;height:5px;background:#37394f;overflow:hidden}
    .track i {display:block;height:100%;background:var(--ink,var(--unknown));border-radius:inherit}
    .gap,.gap small {color:var(--ink,var(--unknown))}
    .gap strong {font-size:18px}
    .notice {color:#dddff6;padding:14px 25px;background:#282b40;font-size:13px}
    .quiet {padding:30px 25px;color:var(--dim);text-align:center}
    footer {display:flex;flex:none;flex-wrap:wrap;align-items:center;padding:16px 25px;gap:10px;
      background:#202233;border-top:1px solid var(--line)}
    footer button:first-child {margin-right:auto}
    button,input {font:inherit;color:inherit}
    button {cursor:pointer;touch-action:manipulation;display:inline-flex;gap:7px;align-items:center;
      justify-content:center;border-radius:8px;line-height:1.2;min-height:43px;padding:8px 16px;
      background:#30334b;border:1px solid #494d69;font-weight:600}
    button:hover {background:#3a3e59}
    button:active {filter:brightness(.92)}
    .primary {background:#bcc7ff;border-color:#bcc7ff;color:#191b31;min-width:102px}
    .primary:hover {background:#d0d8ff}
    button:focus-visible,input:focus-visible {outline:2px solid #e0e7ff;outline-offset:3px}
    .option {display:flex;align-items:center;justify-content:space-between;gap:16px;
      margin:0 24px;padding:18px 0;cursor:pointer}
    .option+.option {border-top:1px solid var(--line)}
    .option b {font-size:15px;font-weight:600}
    input[type="checkbox"] {flex:none;width:21px;height:21px;cursor:pointer;margin:0 2px;accent-color:#b0bffb}
    .percent {display:flex;align-items:center;gap:6px}
    input[type="number"] {background:#24263a;border:1px solid #585e82;
      border-radius:7px;width:78px;padding:9px 4px;text-align:center;font-size:16px}
    @media(max-height:450px) {
      header,footer {padding:8px 14px}
      h2 {font-size:17px} header p {font-size:12px}
      .mark {display:none}
    }
    /* Use the same type scale in portrait and on short, wide phone screens. */
    @media(max-width:690px), (max-width:1024px) and (max-height:500px) {
      dialog {width:min(838px,calc(100vw - 16px));max-height:calc(100vh - 16px);
        max-height:calc(100dvh - 16px);border-radius:12px;font-size:12px;line-height:1.3;
        -webkit-text-size-adjust:100%;text-size-adjust:100%}
      dialog[data-view="settings"] {width:min(535px,calc(100vw - 16px))}
      header {padding:10px 12px;gap:9px;border-top-width:3px}
      h2 {font-size:16px}
      header p {margin-top:3px;font-size:11px}
      .head-text p {gap:2px 8px}
      .mark {width:33px;height:33px;border-radius:9px}
      .mark svg {width:22px;height:22px}
      .grid {gap:8px}
      .labels {font-size:11px;padding:5px 12px}
      .item {min-height:0;padding:8px 12px}
      .name {gap:8px}
      .icon {width:31px;height:31px;border-radius:7px}
      .icon svg {width:24px;height:24px}
      .item strong,.option b {font-size:13px}
      .gap strong {font-size:14px}
      .item small,.dim {margin-top:1px;font-size:11px}
      .track {margin:5px 0 0;height:4px}
      .option {margin:0 12px;padding:11px 0;gap:8px;min-height:44px}
      .option .dim {line-height:1.45;margin-top:3px}
      footer {padding:7px 10px;gap:6px}
      button {font-size:12px;min-height:44px;min-width:44px;padding:7px 11px}
      .primary {min-width:74px}
      .notice,.quiet {padding:10px 12px;font-size:12px}
    }
    @media(max-width:559px) {
      .count,.labels {display:none}
      .grid {grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);gap:5px 8px}
      .name {grid-column:1/-1;grid-row:1;padding-right:76px}
      .gap {grid-row:1;grid-column:2;max-width:72px;justify-self:end}
      .stock {justify-self:start;max-width:none;text-align:left}
      .stock:before {content:"库存 / 所需";display:inline-block;margin-right:6px;font-size:11px;color:var(--dim)}
    }
    @media(min-width:560px) and (max-width:1024px) and (max-height:500px) {
      header {padding:6px 12px}
      .mark {display:none}
      .head-text {display:flex;align-items:center;flex-wrap:wrap;gap:2px 14px}
      .head-text p {margin:0}
      .item {padding-block:3px}
      .option {padding-block:7px}
      footer {padding-block:5px}
    }
    @media(forced-colors:active) {dialog,.item {border:1px solid CanvasText}}
  `;

  const paths = {
    warning: 'M10.3 4.2 2.4 18a2 2 0 0 0 1.8 3h15.6a2 2 0 0 0 1.8-3L13.7 4.2a2 2 0 0 0-3.4 0ZM12 9v4.5M12 17v.2',
    safe: 'M12 2 3.5 5v6c0 5 4.1 8.7 8.5 11 4.4-2.3 8.5-6 8.5-11V5ZM8.3 11.8l2.5 2.5 5.2-5.6',
    food: 'M2 11h20c0 5-4.2 9-10 9S2 16 2 11ZM8 22h8M6 10c0-3 3-5 6-5s6 2 6 5M8 6 6 2M16 6l2-4',
    drink: 'M3 8h14v6a6 6 0 0 1-6 6H9a6 6 0 0 1-6-6ZM17 9h2a3 3 0 0 1 0 6h-2M2 22h18M7 5V2m4 3V2m4 3V2',
    settings: 'M3 6h4m4 0h10M3 12h11m4 0h3M3 18h4m4 0h10M7 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0m7 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0m-7 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  };
  let host, dialog, heading, main, before, report;
  const num = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 2});
  const fmt = n => Number.isFinite(n) ? num.format(n) : '—';
  function duration(hours) {
    if (!Number.isFinite(hours)) return '待估算';
    const minutes = Math.floor(hours * 60 + 1e-7);
    if (!minutes) return hours > 0 ? '不足 1 分钟' : '0 分钟';
    const h = Math.floor(minutes / 60), m = minutes % 60;
    if (h >= 48) return Math.floor(h / 24) + ' 天' + (h % 24 ? ' ' + h % 24 + ' 小时' : '');
    return [h && h + ' 小时', m && m + ' 分钟'].filter(Boolean).join(' ');
  }
  function tag(type, cls, ...nodes) {
    const el = document.createElement(type);
    if (cls) el.className = cls;
    el.append(...nodes);
    return el;
  }
  function svg(kind, size, href) {
    const ns = 'http://www.w3.org/2000/svg';
    const art = document.createElementNS(ns, 'svg');
    art.setAttribute('aria-hidden', 'true');
    art.setAttribute('width', size);
    art.setAttribute('height', size);
    if (typeof href === 'string' && href) {
      try {
        const url = new URL(href, document.baseURI);
        if (url.hash && url.origin === location.origin && /^https?:$/.test(url.protocol)) {
          const use = document.createElementNS(ns, 'use');
          use.setAttribute('href', href);
          art.append(use);
          return art;
        }
      } catch (_) { /* Use a category symbol for a missing sprite. */ }
    }
    const path = document.createElementNS(ns, 'path');
    art.setAttribute('viewBox', '0 0 24 24');
    path.setAttribute('d', paths[kind] || paths.food);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.8');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    art.append(path);
    return art;
  }
  function action(id, text, callback, primary) {
    const b = tag('button', primary ? 'primary' : '', text);
    b.type = 'button';
    b.dataset.action = id;
    b.addEventListener('click', callback);
    return b;
  }
  function isOpen() { return !!(host && host.isConnected && dialog.open); }
  function close() {
    if (dialog && dialog.open && typeof dialog.close === 'function') dialog.close();
    if (host) host.remove();
    if (before && before.isConnected) before.focus?.({preventScroll: true});
    host = dialog = heading = main = before = report = null;
  }
  function acknowledge() {
    close();
    handlers.onClose();
  }
  function mount() {
    before = document.activeElement;
    host = tag('div');
    host.id = 'mwi-supply-check';
    const root = host.attachShadow({mode:'open'});
    dialog = tag('dialog');
    dialog.setAttribute('aria-labelledby', 'supply-heading');
    dialog.setAttribute('aria-modal', 'true');
    dialog.addEventListener('cancel', e => e.preventDefault());
    dialog.addEventListener('mousedown', e => {
      if (e.target === dialog) e.preventDefault();
    });
    dialog.addEventListener('click', e => e.stopPropagation());
    for (const key of ['keydown', 'keyup', 'keypress']) {
      dialog.addEventListener(key, e => {
        e.stopPropagation();
        if (e.key === 'Escape') e.preventDefault();
        if (key !== 'keydown' || e.key !== 'Tab') return;
        const controls = dialog.querySelectorAll('input,button');
        const first = controls[0], last = controls[controls.length - 1];
        if (e.shiftKey ? [first, heading, dialog].includes(root.activeElement) : root.activeElement === last) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      });
    }
    root.append(tag('style', '', css), dialog);
    (document.body || document.documentElement).append(host);
  }
  function layout(view, footer) {
    if (isOpen() && dialog.dataset.view === view && view === 'report') return;
    if (!isOpen()) mount();
    dialog.dataset.view = view;
    heading = tag('header');
    heading.id = 'supply-heading';
    heading.tabIndex = -1;
    main = tag('main');
    dialog.replaceChildren(heading, main, footer);
    if (!dialog.open) {
      try { dialog.showModal(); }
      catch (_) {
        host.dataset.overlay = '';
        dialog.setAttribute('open', '');
        dialog.open = true;
        dialog.setAttribute('role', 'dialog');
      }
    }
    heading.focus({preventScroll:true});
  }
  function header(type, title, details, count) {
    const level = type === 'empty' ? 'low' : type;
    dialog.style.setProperty('--tone', 'var(--' + level + ')');
    dialog.style.setProperty('--wash', ({low:'#472733',risk:'#44332b',ok:'#203a38'})[level] || '#2c3048');
    const icon = level === 'ok' ? 'safe' : level === 'settings' ? 'settings' : 'warning';
    heading.replaceChildren(tag('div', 'mark', svg(icon, 31)),
      tag('div', 'head-text', tag('h2', '', title), tag('p', '', ...details)));
    if (count) heading.append(tag('div', 'count', count));
  }
  function row(item) {
    const {stock, need, gap, hours, rate, status} = item;
    const stockLabel = tag('div', 'stock', tag('strong', '', fmt(stock)), tag('span', '', ' / ' + fmt(need)));
    if (need > 0 && Number.isFinite(stock)) {
      const fill = tag('i');
      fill.style.width = Math.min(100, 100 * stock / need) + '%';
      stockLabel.append(tag('div', 'track', fill));
    }
    const label = {low:'预计不足',risk:'可能不足',empty:'已耗尽',ok:'充足',unknown:'待确认'}[status] || '待确认';
    const missing = status === 'low' || status === 'risk' || status === 'empty';
    const title = missing && gap > 0 ? '补 ' + fmt(gap) : label;
    const extra = title === label ? '' : label;
    const speed = Number.isFinite(rate) ? '每小时 ' + fmt(rate) : '消耗率未知';
    const entry = tag('article', 'item grid',
      tag('div', 'name', tag('span', 'icon', svg(item.kind, 32, item.icon)),
        tag('div', '', tag('strong', '', item.name || item.id), tag('small', '', item.basis || ''))),
      stockLabel, tag('div', '', tag('strong', '', duration(hours)), tag('small', '', speed)),
      tag('div', 'gap', tag('strong', '', title), tag('small', '', extra)));
    entry.dataset.status = status;
    entry.dataset.item = item.id;
    return entry;
  }
  function show(data) {
    report = data;
    const rows = data.rows || [];
    const empty = rows.filter(x => x.status === 'empty').length;
    const low = rows.filter(x => x.status === 'low').length;
    const risk = rows.filter(x => x.status === 'risk').length;
    const uncertain = !rows.length || rows.some(x => x.status === 'unknown');
    const type = empty ? 'empty' : low ? 'low' : risk ? 'risk' : uncertain ? 'unknown' : 'ok';
    const title = {empty:empty + ' 种战斗补给已耗尽',low:'战斗补给预计不足',risk:'战斗补给可能不足',
      unknown:'战备检查',ok:'战斗补给充足'}[type];
    layout('report', tag('footer', '',
      action('settings', '设置', handlers.onSettings), action('check', '重新检查', handlers.onCheck),
      action('ok', '知道了', acknowledge, true)));
    const info = [];
    if (data.name) info.push(tag('span', 'character', data.name));
    if (data.cap > 0) info.push(tag('span', '', '挂机上限 ' + fmt(data.cap) + ' 小时'));
    if (data.target > data.cap) info.push(tag('span', '', '含余量 ' + fmt(data.target) + ' 小时'));
    const count = empty + low + risk;
    header(type, title, info, count ? count + ' 项需留意' : '');
    const content = [];
    if (data.note) content.push(tag('div', 'notice', data.note));
    if (rows.length) {
      content.push(tag('div', 'labels grid', ...['战斗消耗品', '库存 / 所需', '预计续航', '建议补充'].map(s => tag('span', '', s))));
      content.push(...rows.map(row));
    } else if (!data.note) content.push(tag('div', 'quiet', '当前没有可检查的战斗消耗品。'));
    const scroll = main.scrollTop;
    main.replaceChildren(...content);
    main.scrollTop = scroll;
  }
  function settings(config, info) {
    const inputs = {};
    const option = (key, title, help) => {
      const input = inputs[key] = tag('input');
      input.name = key;
      input.setAttribute('aria-label', title);
      const label = tag('label', 'option', tag('span', '', tag('b', '', title), tag('span', 'dim', help)));
      if (key === 'margin') {
        Object.assign(input, {type:'number', min:'0', max:'100', step:'1', required:true, value:config.margin ?? 0});
        label.append(tag('span', 'percent', input, '%'));
      } else {
        input.type = 'checkbox';
        input.checked = !!config[key];
        label.append(input);
      }
      return label;
    };
    function save() {
      if (!inputs.margin.reportValidity()) return;
      const next = {margin:inputs.margin.valueAsNumber, sound:inputs.sound.checked, showAll:inputs.showAll.checked,
        idle:inputs.idle.checked, conservative:inputs.conservative.checked};
      close();
      handlers.onSave(next);
    }
    layout('settings', tag('footer', '', action('check', '立即检查', handlers.onCheck),
      action('cancel', '取消', () => report ? show(report) : acknowledge()),
      action('save', '保存', save, true)));
    header('settings', '战备检查设置', [tag('span', '', info || '按角色离线挂机上限检查战斗补给')]);
    main.replaceChildren(
      option('showAll', '每次上线都弹出检查结果', '补给充足时也显示绿色报告。关闭后仅在补给不足时弹窗。'),
      option('margin', '安全余量', '额外预留 0% 至 100% 的挂机时间。'),
      option('idle', '非战斗时也检查', '即使正在进行生活技能，上线时也检查战斗槽。'),
      option('conservative', '没有记录时保守提醒', '把按最快消耗估算的橙色项也算作预警。'),
      option('sound', '提示音', '只在自动预警时播放，补给充足时不响。'));
  }
  return {show, close, isOpen, settings};
}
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
})();
