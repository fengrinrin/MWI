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
