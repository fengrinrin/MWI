const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const source = readFileSync(join(__dirname, '..', 'src', 'history.js'), 'utf8');
const historyFactory = Function(source + '\nreturn createSupplyHistory;')();
const id = '/items/star_fruit_yogurt';
const hash = 'demo-item-hash';
const demoId = 424242;
const start = Date.parse('2026-01-31T12:00:00Z');
const iso = t => new Date(t).toISOString();

function fixture(opts = {}) {
  const c = {
    ready: true, characterId: demoId, actionId: '/actions/combat/fly',
    actionInstanceId: 700, partyId: 0, profile: {skills: ['a', 'b'], equipment: ['z']},
    items: [{itemHrid: id, count: 100, cooldownSeconds: 60}], ...opts.context
  };
  let at = opts.at ?? start;
  let dirty = 0;
  const h = historyFactory({data: opts.data, now: () => at, onChange: () => dirty++});
  const consume = (n, extra = {}) => ({itemHrid: id, itemHash: hash, count: n, ...extra});
  const event = (type, extra = {}) => h.observe({type,...extra}, c);
  const tick = sec => { at += sec * 1000; };
  const battle = (n, team = [], extra = {}) => event('new_battle', {
    battleId: 42, combatStartTime: iso(start - 1000000),
    players: [
      ...team.map(k => ({character: {id: k}, combatConsumables: [consume(70, {itemHash: 'other'})]})),
      {character: {id: c.characterId}, combatConsumables: [consume(n)]}
    ], ...extra
  });
  const use = (n, sec = 90, msg = {}, item = {}) => {
    tick(sec);
    event('battle_consumable_ability_updated', {consumable: consume(n, item), ...msg});
  };
  const inventory = (n, type='items_updated') => event(type, {
    endCharacterItems: [{itemHrid: id, count:n, itemLocationHrid: '/item_locations/inventory', enhancementLevel:0}]
  });
  const read = () => h.estimate(id, c);
  const dump = () => JSON.parse(JSON.stringify(h.dump()));
  return {c, h, event, tick, battle, use, inventory, read, dump, dirty: () => dirty};
}

test('实时记录需三个有效间隔，频率按有效时间加权，物品独立', () => {
  const f = fixture();
  f.battle(100);
  f.use(99, 1);
  f.use(98, 80);
  f.use(97, 90);
  assert.equal(f.read(), null);
  f.use(96, 100);
  assert.deepEqual(f.read(), {rate:40, uses:3, seconds:270, source:'online'});
  assert.equal(f.h.estimate('/items/peach_yogurt', f.c), null);
  assert.ok(f.dirty() > 0);
  assert.doesNotMatch(JSON.stringify(f.dump()), /demo-item-hash|\/actions\/combat|equipment|424242/);
});

test('持久化按角色、装备、技能、槽位速度区分，字段排序不影响匹配，7 天失效', () => {
  const f = fixture();
  f.battle(100);
  for(let n = 99; n >= 96; n--) f.use(n, 60);
  const g = fixture({data:f.dump(), at:start + 300000});
  g.c.profile = {equipment:['z'], skills:['a','b']};
  assert.equal(g.read().rate, 60);
  for (const patch of [
    {characterId:123}, {actionId:'/actions/combat/rat'}, {profile:{equipment:['x'],skills:['a','b']}},
    {profile:{equipment:['z'],skills:['a','c']}}, {ready:false}, {partyId:10},
    {items:[{itemHrid:id,count:80,cooldownSeconds:59}]}
  ]) assert.equal(g.h.estimate(id,{...g.c,...patch}), null);
  g.tick(7*86400);
  assert.equal(g.read(), null);
  assert.equal(g.dump().rows.length, 0);
});

test('识别当前角色，忽略队友、其他战斗、公会战与重复消息，变更队伍时不沿用', () => {
  const f = fixture({context:{partyId:19}});
  f.battle(100, [8]);
  for (let n = 99; n >= 96; n--) {
    f.use(n,10,{}, {itemHash:'other'});
    f.use(n,5,{characterId:8});
    f.use(n,5,{characterID:8});
    f.use(n,10,{battleId:17});
    f.use(n,10,{isGuildBattle:true});
    f.use(n,20);
    f.use(n,0);
  }
  assert.equal(f.read().rate,60);
  assert.equal(f.dump().checkpoint,null);
  f.battle(96,[9]);
  assert.equal(f.read(), null);
  f.battle(96,[8]);
  assert.equal(f.read().rate,60);
  f.event('battle_updated',{battleId:42,pMap:{0:{leftCombat:true}}});
  assert.equal(f.read(),null);
});

test('允许战斗和背包更新两种到达顺序及同一战斗的波次切换', () => {
  const f = fixture();
  f.battle(100);
  for(let n = 99; n >= 96; n--) {
    f.tick(89);
    if (n%2 === 0) f.inventory(n);
    f.use(n,1);
    f.inventory(n,'action_completed');
    f.battle(n,[],{battleId:110-n,combatStartTime:iso(start + 90000*(100-n))});
  }
  assert.deepEqual(f.read(), {rate:40,uses:3,seconds:270,source:'online'});
});

test('无动作实例的旧格式战斗，在 combatStartTime 变化时重新计时', () => {
  const f = fixture({context:{actionInstanceId:undefined}});
  f.battle(100);
  f.use(99,60);
  f.battle(99,[],{battleId:43,combatStartTime:iso(start+60000)});
  f.use(98,60);
  assert.equal(f.dump().rows.length,0);
  f.battle(98,[],{battleId:44,combatStartTime:iso(start+60000)});
  f.use(97,60);
  assert.equal(f.dump().rows.length,1);
});

test('战斗冷却重置可从换波快照补记实耗，用服务器时钟校正网络延迟且不会重复计数', () => {
  const f = fixture();
  const server = start + 30*60*1000;
  f.event('init_character_data', {currentTimestamp:iso(server)});
  f.battle(100);
  for (let k=1;k<=4;k++) {
    const count = 100-k;
    const availableTime = iso(server + k * 90000 + 60000);
    const consumable = {itemHrid:id,itemHash:hash,count,availableTime};
    f.tick(k === 1 ? 92 : 91);
    if (k%2 === 0) f.event('battle_consumable_ability_updated',{consumable});
    f.battle(count,[],{battleId:42+k,players:[{character:{id:demoId},combatConsumables:[consumable]}]});
    f.event('battle_consumable_ability_updated',{consumable});
  }
  assert.deepEqual(f.read(),{rate:40,seconds:270,uses:3,source:'online'});
});

test('未重置冷却、其他角色、时间异常及缺少冷却证据的背包快照不采样', () => {
  const f = fixture();
  f.battle(100);
  const first = iso(start+150000);
  f.use(99,90,{}, {availableTime:first});
  f.use(98,90,{}, {availableTime:first});
  f.use(97,90,{}, {availableTime:iso(start+36000000)});
  f.use(96,90,{}, {availableTime:iso(start-1000000)});
  f.use(95,90,{}, {availableTime:'invalid'});
  f.use(94,90,{}, {availableTime:'invalid'});
  f.battle(93);
  for (const owner of ['characterId','characterID']) {
    for(let n=92;n>=88;n--) f.use(n,90,{[owner]:8});
  }
  assert.equal(f.dump().rows.length,0);
});

test('购买、出售、丢弃、补货、快照差额、短时间异常扣除均不生成实耗记录', () => {
  const f = fixture();
  f.battle(100);
  f.use(99);
  f.inventory(1000);
  f.use(999);
  f.inventory(40);
  f.use(39);
  f.inventory(38);
  f.use(38);
  f.battle(20);
  f.use(19);
  f.use(18,1);
  f.use(16);
  f.use(1100);
  f.use(1099);
  assert.equal(f.dump().rows.length,0);
});

test('断线、长时静默和切换动作均切断计时，有心跳的长冷却正常记录', () => {
  const f = fixture();
  f.battle(100);
  f.use(99);
  f.use(98,125);
  f.battle(98);
  f.use(97);
  f.h.reset();
  f.use(96);
  f.battle(96);
  f.use(95);
  f.c.actionInstanceId++;
  f.use(94);
  assert.equal(f.dump().rows.length,0);
  f.c.items[0].cooldownSeconds = 250;
  f.battle(94);
  for (let n = 93; n >= 90; n--) {
    for (let i=0;i<4;i++) {
      f.tick(60);
      f.event('battle_updated',{battleId:42,pMap:{}});
    }
    f.use(n,30);
  }
  assert.equal(f.read().seconds,810);
});

function offlineSetup() {
  const f = fixture();
  f.battle(100);
  f.h.reset();
  const g = fixture({data:f.dump(),at:start + 7200000});
  g.c.items[0].count = 60;
  const report = {character:{id:demoId,lastOfflineTime:iso(start),inactiveTime:iso(start+3600000)},
    currentTimestamp:iso(start+7200000),offlineItems:[{itemHrid:id,offlineCount:-40}]};
  return {g,report};
}

test('离线统计按上次有效进度截断，重复初始化不重复累计，在线离线加权', () => {
  const {g,report} = offlineSetup();
  g.event('init_character_data', report);
  g.event('init_character_data', report);
  assert.deepEqual(g.read(), {rate:40,uses:40,seconds:3600,source:'offline'});
  assert.equal(g.dump().checkpoint,null);
  g.battle(60);
  g.use(59);
  g.use(58);
  assert.deepEqual(g.read(), {rate:40,uses:41,seconds:3690,source:'combined'});
});

test('同一离线区间不满足连续性、有效时长、时钟、库存或冷却校验时弃用', () => {
  for (const adjust of [
    (c,m)=>{m.character.id = 8;}, (c,m)=>{m.character.lastOfflineTime=iso(start+200000);},
    (c,m)=>{delete m.character.inactiveTime;}, (c,m)=>{delete m.currentTimestamp;},
    (c,m)=>{m.currentTimestamp=iso(start+120000);}, (c,m)=>{m.currentTimestamp=iso(start+1700000);},
    (c,m)=>{m.offlineItems[0].offlineCount=-2;}, (c,m)=>{m.offlineItems[0].offlineCount=40;},
    (c,m)=>{m.offlineItems.push({...m.offlineItems[0]});},(c,m)=>{m.offlineItems=null;},
    c=>{c.partyId=7;}, c=>{c.actionInstanceId++;}, c=>{c.profile.skills=['k'];},
    c=>{c.items[0].count=0;}, c=>{c.ready=false;}
  ]) {
    const {g,report} = offlineSetup();
    adjust(g.c,report);
    g.event('init_character_data',report);
    assert.equal(g.dump().rows.length,0, String(adjust));
  }
});

test('历史存储有界，配置摘要不保留角色详情，损坏数据可安全忽略', () => {
  const f = fixture({data:{v:1,rows:[null,{}, {profile:'x'}],checkpoint:null}});
  for(let n = 0; n<120; n++) {
    f.c.profile = {equipment:['gear-'+n]};
    f.battle(100);
    f.use(99,10);
    f.use(98,60);
  }
  assert.equal(f.dump().rows.length,96);
  assert.doesNotMatch(JSON.stringify(f.dump()), /gear-/);
});
