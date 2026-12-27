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
