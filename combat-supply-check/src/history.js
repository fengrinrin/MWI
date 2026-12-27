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
