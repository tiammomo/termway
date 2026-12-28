import * as deskUI from "../packages/web/state"
import { closeSidebar, notify } from '../packages/shared/client';
import { bounds, clamp, one, remove, select, split } from './ssh-layout.js';
import { demos } from './ssh-demo.js';
export const sessionLimit = 12
export function useWorkspace() {
  const tabs = deskUI.cell([]);
  const view = deskUI.cell(one());
  const selected = deskUI.derive(() => view.value.active);
  const current = deskUI.derive(() => tabs.value.find(tab => tab.id === selected.value));
  const terminals = new Map();
  const stage = deskUI.cell(null);
  const size = deskUI.cell({
    width: 0,
    height: 0
  });
  const ratios = deskUI.cell({
    columns: 50,
    rows: 50
  });
  const wide = deskUI.derive(() => size.value.width >= 620);
  const direction = deskUI.derive(() => view.value.direction === 'columns' && !wide.value ? 'rows' : view.value.direction);
  const limits = deskUI.derive(() => bounds(size.value.width, size.value.height, direction.value));
  const ratio = deskUI.derive({
    get: () => clamp(ratios.value[direction.value], limits.value),
    set: value => {
      ratios.value[direction.value] = clamp(value, limits.value);
    }
  });
  const splitStyle = deskUI.derive(() => direction.value === 'single' ? {} : {
    '--first': ratio.value + 'fr',
    '--second': 100 - ratio.value + 'fr'
  });
  const splitActive = deskUI.derive(() => direction.value !== 'single');
  const switchTabs = deskUI.derive(() => tabs.value.map(({
    id,
    label
  }) => ({
    id,
    label,
    active: selected.value === id,
    run: () => activate(id)
  })));
  let observer;
  deskUI.mountEffect(() => {
    observer = new ResizeObserver(([entry]) => {
      size.value = entry.contentRect;
    });
    observer.observe(stage.value);
  });
  deskUI.cleanupEffect(() => observer.disconnect());
  function resize(event) {
    if (event.type === 'pointerdown') {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const box = stage.value.getBoundingClientRect();
    ratio.value = direction.value === 'columns' ? (event.clientX - box.left) * 100 / box.width : (event.clientY - box.top) * 100 / box.height;
  }
  function resizeByKey(event) {
    const keys = direction.value === 'columns' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    if (event.key === 'Home') ratio.value = limits.value.min;else if (event.key === 'End') ratio.value = limits.value.max;else if (event.key === 'Enter') ratio.value = 50;else if (keys.includes(event.key)) ratio.value += event.key === keys[0] ? -5 : 5;else return;
    event.preventDefault();
  }
  function newTab(profile) {
    const id = crypto.randomUUID();
    let label = profile.name;
    let i = 1;
    while (tabs.value.some(tab => tab.label === label)) label = profile.name + ' (' + ++i + ')';
    return {
      id,
      label,
      profile,
      state: 'connecting',
      size: {}
    };
  }
  function choose(id) {
    if (selected.value !== id && view.value.slots.includes(id)) {
      view.value = select(view.value, id);
      deskUI.afterPaint(scrollTab);
    }
  }
  function scrollTab() {
    document.querySelector('.ssh-tabs .tab.active')?.scrollIntoView({
      block: 'nearest',
      inline: 'nearest'
    });
  }
  async function activate(id, focusTab = false) {
    if (!tabs.value.some(tab => tab.id === id)) return;
    view.value = select(view.value, id);
    closeSidebar();
    await deskUI.afterPaint();
    if (selected.value !== id) return;
    scrollTab();
    if (focusTab) document.querySelector('.ssh-tabs .tab.active .ssh-tab-btn')?.focus();else terminals.get(id)?.focus();
  }
  async function open(profile, credentials, retryId) {
    const index = tabs.value.findIndex(tab => tab.id === retryId && tab.state === 'closed');
    if (index < 0 && tabs.value.length >= sessionLimit)
      return notify('最多同时打开 12 个会话标签，请先关闭不再使用的会话。', 'info');
    const tab = newTab(profile);
    if (index !== -1) {
      tab.label = tabs.value[index].label;
      tabs.value.splice(index, 1, tab);
      view.value.slots = view.value.slots.map(id => id === retryId ? tab.id : id);
    } else {
      tabs.value.push(tab);
      if (view.value.slots[1] === '') view.value.slots[1] = tab.id;
    }
    await activate(tab.id);
    if (!profile.demo) terminals.get(tab.id)?.start(credentials);
  }
  function changeLayout(mode) {
    if (!current.value) return;
    const requested = mode === direction.value ? 'single' : mode;
    let other = tabs.value.find(tab => tab.id !== selected.value && tab.state !== 'closed');
    // Only simulated sessions may be created without a user login action.
    if (!other && current.value.profile.demo && requested !== 'single' && !splitActive.value && tabs.value.length < sessionLimit) {
      other = newTab(demos.find(profile => profile.id !== current.value.profile.id));
      tabs.value.push(other);
    }
    view.value = split(view.value, requested, other?.id);
    ratio.value = 50;
    activate(selected.value);
  }
  function swap() {
    if (!view.value.slots[1]) return;
    view.value.slots.reverse();
    ratio.value = 100 - ratio.value;
    activate(selected.value);
  }
  function pair(id) {
    if (id === selected.value || current.value?.state !== 'ready' ||
        !tabs.value.some(tab => tab.id === id && tab.state === 'ready')) return;
    view.value = split(one(selected.value), wide.value ? 'columns' : 'rows', id);
    ratio.value = 50;
    activate(selected.value);
  }
  function closeTab(tab) {
    if (!tab.profile.demo && tab.state !== 'closed' && !window.confirm('关闭“' + tab.label + '”将断开 SSH 会话，确定继续？')) return;
    closeConfirmed([tab.id]);
  }
  // IDs are captured by the confirmation dialog. A reconnected PTY has
  // a fresh id, so a delayed confirmation cannot close a new connection.
  function closeConfirmed(ids) {
    const keep = tabs.value.filter(tab => !ids.includes(tab.id));
    let nextView = view.value;
    for (const tab of tabs.value.filter(tab => ids.includes(tab.id))) {
      nextView = remove(nextView, tab.id, keep.map(item => item.id));
    }
    tabs.value = keep;
    view.value = nextView;
    if (selected.value) activate(selected.value);
  }
  function closeDisconnected() {
    closeConfirmed(tabs.value.filter(tab => tab.state === 'closed').map(tab => tab.id));
  }
  function cycle(step, focusedTab) {
    // Arrow keys on the strip stay on the strip. Terminal shortcuts transfer
    // input focus to the other terminal, exactly like a pointer activation.
    const index = tabs.value.findIndex(tab => tab.id === (focusedTab ?? selected.value));
    if (index !== -1) activate(tabs.value[(index + step + tabs.value.length) % tabs.value.length].id, !!focusedTab);
  }
  function moveTab(event, target) {
    const id = event.dataTransfer.getData('application/x-termway-tab');
    const from = tabs.value.findIndex(tab => tab.id === id);
    const to = tabs.value.indexOf(target);
    if (from < 0 || to < 0 || from === to) return;
    tabs.value.splice(to, 0, ...tabs.value.splice(from, 1));
  }
  return {
    tabs,
    view,
    selected,
    current,
    terminals,
    stage,
    splitStyle,
    splitActive,
    switchTabs,
    wide,
    limits,
    ratio,
    resize,
    resizeByKey,
    direction,
    choose,
    activate,
    open,
    changeLayout,
    swap,
    closeTab,
    closeConfirmed,
    pair,
    closeDisconnected,
    cycle,
    moveTab
  };
}
