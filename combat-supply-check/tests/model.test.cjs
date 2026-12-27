const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const source = readFileSync(join(__dirname, '..', 'src', 'model.js'), 'utf8');
const {createSupplyState, supplyConfig, calculateSupply, needsSupplyAlert} =
  Function(source + '\nreturn {createSupplyState, supplyConfig, calculateSupply, needsSupplyAlert};')();

const combat = '/action_types/combat', inv = '/item_locations/inventory';
const coffee = '/items/ultra_magic_coffee', yogurt = '/items/star_fruit_yogurt';
const gummy = '/items/star_fruit_gummy', donut = '/items/spaceberry_donut';
const stack = (itemHrid, count, extra) => ({itemLocationHrid:inv, enhancementLevel:0, itemHrid, count, ...extra});
const slots = (...ids) => ({[combat]:ids.map(itemHrid => itemHrid ? {itemHrid,isActive:false} : null)});
const unit = stats => ({combatDetails:{combatStats:{foodSlots:2,drinkSlots:2,...stats}}});
const trigger = (condition, comparator='is_inactive',value=0) => ({
  dependencyHrid:'/combat_trigger_dependencies/self', conditionHrid:'/combat_trigger_conditions/'+condition,
  comparatorHrid:'/combat_trigger_comparators/'+comparator, value
});
const missingMP = trigger('missing_mp','greater_than_equal',350);
const fight = {actionHrid:'/actions/combat/zone_a',id:7,ordinal:1,partyID:0};
function login(patch) {
  return {
    type:'init_character_data', character:{id:101,name:'甲'}, characterInfo:{offlineHourCap:24},
    characterItems:[stack(coffee,288)], combatUnit:unit(), characterActions:[fight],
    actionTypeFoodSlotsMap:slots(), actionTypeDrinkSlotsMap:slots(coffee), ...patch
  };
}
function fixture(patch, dict) {
  const state = createSupplyState();
  const send = message => state.update(message);
  if (dict) send({type:'init_client_data',itemDetailMap:dict});
  send(login(patch));
  const ctx = () => state.snapshot();
  const report = (opts,history,translate,sprite) => calculateSupply(ctx(),supplyConfig(opts),history,translate,sprite);
  const row = (...args) => report(...args).rows[0];
  const alerts = (opts,history) => needsSupplyAlert(report(opts,history),supplyConfig(opts));
  return {send, ctx, row, report, alerts};
}

// 独立列出已确认的七种三档咖啡和六种特殊咖啡。升级款触发条件仍使用基础款 HRID。
const coffeeNames = [];
for (const [base,name] of Object.entries({
  stamina:'耐力',intelligence:'智力',defense:'防御',attack:'攻击',melee:'近战',ranged:'远程',magic:'魔法'
})) {
  for(const [prefix,label] of [['',''],['super_','超级'],['ultra_','究极']]) {
    coffeeNames.push([prefix+base,label+name,base]);
  }
}
for(const [base,name] of Object.entries({
  wisdom:'经验',lucky:'幸运',swiftness:'迅捷',channeling:'吟唱',critical:'暴击',dragon_scale:'龙鳞'
})) coffeeNames.push([base,name,base]);
for(const [slug,name,base] of coffeeNames) {
  test(name+'咖啡 · 默认条件、缓存回退与饮料浓度',()=>{
    const id='/items/'+slug+'_coffee';
    const f=fixture({actionTypeDrinkSlotsMap:slots(id),characterItems:[stack(id,316)],
      combatUnit:unit({drinkConcentration:0.10,foodHaste:0.25})});
    const before=f.row();
    assert.equal(before.name,name+'咖啡');
    assert.equal(before.need,317);
    assert.equal(before.gap,1);
    assert.equal(before.status,'low');
    f.send({type:'init_client_data',itemDetailMap:{[id]:{consumableDetail:{
      cooldownDuration:300e9,defaultCombatTriggers:[trigger(base+'_coffee')]
    }}}});
    assert.deepEqual(f.row(),before);
    f.send({type:'combat_triggers_updated',combatTriggerTypeHrid:'/combat_trigger_types/consumable',
      itemHrid:id,combatTriggers:[trigger(base+'_coffee'),missingMP]});
    assert.equal(f.row().status,'risk');
  });
}

test('全部 28 款战斗食品在词典缓存未命中时仍能按 60 秒基础冷却估算',()=>{
  const berries={blueberry:'蓝莓',blackberry:'黑莓',strawberry:'草莓',mooberry:'哞莓',marsberry:'火星莓',spaceberry:'太空莓'};
  const fruits={apple:'苹果',orange:'橙子',plum:'李子',peach:'桃子',dragon_fruit:'火龙果',star_fruit:'杨桃'};
  const food={donut:'甜甜圈',cupcake:'纸杯蛋糕',yogurt:'酸奶',gummy:'软糖'};
  for(const [key,name] of Object.entries(berries)){
    food[key+'_donut']=name+'甜甜圈';
    food[key+'_cake']=name+'蛋糕';
  }
  for(const [key,name] of Object.entries(fruits)){
    food[key+'_gummy']=name+'软糖';
    food[key+'_yogurt']=name+'酸奶';
  }
  assert.equal(Object.keys(food).length,28);
  for(const [slug,name] of Object.entries(food)){
    const id='/items/'+slug;
    const r=fixture({actionTypeFoodSlotsMap:slots(id),actionTypeDrinkSlotsMap:slots(),characterItems:[stack(id,1439)]}).row();
    assert.deepEqual([r.name,r.rate,r.status,r.gap],[name,60,'risk',1],id);
  }
});

test('六槽示例中的三种食物与三种咖啡独立计算，忽略倒计时和重复槽位',()=>{
  const lucky='/items/lucky_coffee', defense='/items/defense_coffee';
  const f=fixture({
    actionTypeFoodSlotsMap:slots(gummy,yogurt,donut),
    actionTypeDrinkSlotsMap:{[combat]:[coffee,lucky,defense].map(itemHrid=>({itemHrid,duration:123e9,isActive:true}))},
    characterItems:[stack(gummy,43200),stack(yogurt,36000),stack(donut,5400),
      stack(coffee,2880),stack(lucky,2160),stack(defense,1440)]
  },{[yogurt]:{consumableDetail:{cooldownDuration:60e9,recoveryDuration:30e9,defaultCombatTriggers:[missingMP]}}});
  assert.deepEqual(f.report().rows.map(x=>[x.name,x.stock,x.rate]),[
    ['太空莓甜甜圈',5400,60],['防御咖啡',1440,12],['幸运咖啡',2160,12],
    ['究极魔法咖啡',2880,12],['杨桃酸奶',36000,60],['杨桃软糖',43200,60]
  ]);
  assert.equal(f.alerts(),false);
  f.send({type:'action_type_consumable_slots_updated',actionTypeDrinkSlotsMap:slots(coffee,null,coffee)});
  assert.equal(f.report().rows.length,4);
});

test('未列入名称表的物品使用真实冷却、游戏词条和已有图标，未知冷却不胡猜',()=>{
  const id='/items/new_battle_drink', backup='/items/other_supply';
  const f=fixture({actionTypeDrinkSlotsMap:slots(id,backup),characterItems:[stack(id,10),stack(backup,1)]});
  assert.equal(f.row().status,'unknown');
  f.send({type:'init_client_data',itemDetailMap:{[id]:{name:'New drink',consumableDetail:{
    cooldownDuration:150e9,defaultCombatTriggers:[missingMP]}}}});
  assert.equal(f.row().name,'New drink');
  const r=f.row({},null,key=>key==='itemNames.'+id?'新饮品':key,'/items_sprite.svg');
  assert.equal(r.name,'新饮品');
  assert.equal(r.icon,'/items_sprite.svg#new_battle_drink');
  assert.equal(r.need,576);
  assert.equal(r.status,'risk');
  assert.equal(f.alerts({conservative:false}),false);
});

test('缺少完整角色快照时不报断粮，空背包则报断粮；离线消耗不能扣两次',()=>{
  for(const k of ['character','characterItems','combatUnit','actionTypeDrinkSlotsMap','actionTypeFoodSlotsMap']){
    const f=fixture({[k]:undefined});
    assert.equal(f.ctx().ready,false,k);
    assert.equal(f.alerts(),false,k);
  }
  const f=fixture({characterItems:[],offlineItems:[{itemHrid:coffee,offlineCount:-180}]});
  assert.equal(f.row().status,'empty');
  assert.equal(f.row().gap,288);
  assert(f.alerts({conservative:false}));
  f.send(login({offlineItems:[{itemHrid:coffee,offlineCount:-180}]}));
  assert.equal(f.row().stock,288);
  assert.equal(f.alerts(),false);
});

test('仅处理当前解锁的战斗槽，生活茶、强化物品和其他位置不混入库存',()=>{
  const f=fixture({combatUnit:unit({drinkSlots:0,foodSlots:0}),
    actionTypeFoodSlotsMap:{...slots(null,yogurt,gummy),'/action_types/brewing':[{'itemHrid':donut}]},
    actionTypeDrinkSlotsMap:slots(coffee,'/items/lucky_coffee'),
    characterItems:[stack(coffee,1234,{enhancementLevel:1}),stack(coffee,5432,{itemLocationHrid:'/item_locations/main_hand'})]});
  assert.deepEqual(f.report().rows.map(x=>[x.id,x.stock]),[[coffee,0]]);
  f.send({type:'character_stats_updated',combatUnit:unit({drinkSlots:1,foodSlots:1})});
  assert.equal(f.report().rows.length,3);
  f.send({type:'action_type_consumable_slots_updated',actionTypeFoodSlotsMap:slots(),actionTypeDrinkSlotsMap:slots()});
  assert.equal(f.alerts(),false);
  assert.equal(f.report().rows.length,0);
});

test('补货、动作完成及信息刷新均按新库存和上限重算，切换角色清空上个背包',()=>{
  const f=fixture({characterItems:[]});
  f.send({type:'items_updated',endCharacterItems:[stack(coffee,287)]});
  assert.equal(f.row().gap,1);
  f.send({type:'action_completed',endCharacterAction:fight,endCharacterItems:[stack(coffee,180),stack(coffee,288)]});
  assert.equal(f.row().gap,0);
  f.send({type:'character_info_updated',characterInfo:{offlineHourCap:34}});
  assert.equal(f.row().gap,120);
  f.send(login({character:{id:202,name:'乙'},characterItems:[],characterInfo:{offlineHourCap:10}}));
  assert.equal(f.ctx().characterId,202);
  assert.equal(f.report().name,'乙');
  assert.equal(f.row().stock,0);
  assert.equal(f.row().need,120);
});

test('上限未知时只对确实耗尽的物品预警',()=>{
  const f=fixture({characterInfo:{},characterItems:[stack(coffee,1)]});
  assert.equal(f.row().status,'unknown');
  assert.equal(f.row().gap,null);
  assert.equal(f.alerts(),false);
  f.send({type:'items_updated',endCharacterItems:[stack(coffee,0)]});
  assert.equal(f.row().status,'empty');
  assert.equal(f.alerts(),true);
});

test('战斗快照和消耗更新只跟踪当前角色，拒绝公会试炼和其他角色物品哈希',()=>{
  const f=fixture();
  const use=(id,count)=>({itemHrid:coffee,itemHash:[id,inv,coffee,0].join('::'),count});
  const player=(id,count)=>({character:{id},combatConsumables:[use(id,count)]});
  f.send({type:'new_battle',players:[player(22,0),player(101,183)]});
  assert.equal(f.row().stock,183);
  f.send({type:'new_battle',isGuildBattle:true,players:[player(101,0)]});
  const update={type:'battle_consumable_ability_updated',consumable:use(101,182)};
  for(const changes of [{consumable:use(201,0)},{characterID:99},{isGuildBattle:true},{consumable:null}]) {
    f.send({...update,...changes});
    assert.equal(f.row().stock,183);
  }
  f.send(update);
  assert.equal(f.row().stock,182);
});

test('有条件食物按实耗优先，未达样本要求按食物急速保守估算，显式空条件按满速',()=>{
  const f=fixture({actionTypeFoodSlotsMap:slots(yogurt),actionTypeDrinkSlotsMap:slots(),
    characterItems:[stack(yogurt,720)],combatUnit:unit({foodHaste:0.25,drinkConcentration:0.10})},
    {[yogurt]:{consumableDetail:{cooldownDuration:60e9,defaultCombatTriggers:[missingMP]}}});
  assert.equal(f.row().rate,75);
  assert.equal(f.row().status,'risk');
  assert(f.alerts());
  assert.equal(f.alerts({conservative:false}),false);
  const history={estimate:(id,ctx)=>id===yogurt && ctx.actionId===fight.actionHrid?{rate:30,uses:10,source:'offline'}:null};
  assert.equal(f.row({},history).hours,24);
  assert.equal(f.alerts({},history),false);
  assert.equal(f.row({margin:10},history).gap,72);
  assert.equal(f.row({},{estimate:()=>({rate:120,uses:8})}).rate,75);
  f.send({type:'all_combat_triggers_updated',consumableCombatTriggersMap:{[yogurt]:[]}});
  assert.equal(f.row({},history).rate,75);
  assert.equal(f.row({},history).status,'low');
  assert(f.alerts({conservative:false},history));
});

test('条件咖啡按实耗，普通咖啡始终按浓度，切回生活动作不用战斗历史',()=>{
  const f=fixture({characterItems:[stack(coffee,168)]});
  const h={estimate:()=>({rate:7,uses:4,source:'online'})};
  assert.equal(f.row({},h).status,'low');
  f.send({type:'combat_triggers_updated',itemHrid:coffee,combatTriggers:[trigger('lucky_coffee')]});
  assert.equal(f.row({},h).status,'ok');
  f.send({type:'actions_updated',endCharacterActions:[{...fight,isDone:true},{id:2,actionHrid:'/actions/milking/cow'}]});
  assert.equal(f.ctx().actionId,'');
  assert.equal(f.row({},h).status,'risk');
});

test('组队优先，结束后恢复之前的行动；装备和技能改变影响样本归属，库存数量变化不影响',()=>{
  const f=fixture();
  const old=f.ctx().profile;
  f.send({type:'items_updated',endCharacterItems:[stack(coffee,120)]});
  assert.deepEqual(f.ctx().profile,old);
  const party={...fight,id:55,partyID:730,ordinal:3,actionHrid:'/actions/combat/zone_b'};
  f.send({type:'actions_updated',endCharacterActions:[party]});
  assert.equal(f.ctx().partyId,730);
  assert.equal(f.ctx().actionId,party.actionHrid);
  f.send({type:'actions_updated',endCharacterActions:[{...party,isDone:true}]});
  assert.deepEqual(f.ctx().profile,old);
  f.send({type:'items_updated',endCharacterItems:[stack('/items/sword',1,{itemLocationHrid:'/item_locations/main_hand'})]});
  const equipped=f.ctx().profile;
  assert.notDeepEqual(equipped,old);
  f.send({type:'abilities_updated',endCharacterAbilities:[{abilityHrid:'/abilities/swing',level:10}]});
  assert.notDeepEqual(f.ctx().profile,equipped);
});

test('升级时保留旧角色偏好，新增的全绿报告默认开启，支持关闭',()=>{
  const old={margin:15,idle:false,sound:true,conservative:false};
  assert.equal(supplyConfig().showAll,true);
  assert.deepEqual(supplyConfig(old),{...old,showAll:true});
  assert.deepEqual(supplyConfig({...old,showAll:false}),{...old,showAll:false});
});

test('整杯边界消除浮点噪声，未满一杯的缺口仍进一，安全余量独立于基础上限',()=>{
  for(const [cap,boost,margin,need] of [[10,0.1,0,132],[24,0,0,288],[24,0.1,0,317],[20,0.1,10,291],[24,0.25,10,396]]){
    const f=fixture({characterInfo:{offlineHourCap:cap},combatUnit:unit({drinkConcentration:boost}),
      characterItems:[stack(coffee,need)]});
    assert.equal(f.row({margin}).need,need);
    assert.equal(f.alerts({margin}),false);
    f.send({type:'items_updated',endCharacterItems:[stack(coffee,need-1)]});
    assert.equal(f.row({margin}).gap,1);
  }
  assert.equal(supplyConfig().margin,0);
  assert.equal(supplyConfig({margin:-1}).margin,0);
  assert.equal(supplyConfig({margin:NaN}).margin,0);
  assert.equal(supplyConfig({margin:999}).margin,100);
});
