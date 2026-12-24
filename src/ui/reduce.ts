import {
  approvalId,
  bodyHeight,
  defaultPosition,
  dimension,
  screenFrame,
  screens,
  visibleItems,
  type Action,
  type Screen,
  type ScreenItem,
  type ViewState,
} from './model.js';
import { detailLimit, paneMargin } from './frame.js';

const clamp = (value: number, max: number) => Math.max(0, Math.min(value, max));

/**
 * The deepest detail scroll either surface can show. Both draw inside a margin
 * of their own; the layout clamps the shallower surface.
 */
function scrollLimit(v: ViewState) {
  const inner = v.width >= 46 ? v.width - 4 : v.width;
  const pane = v.width - 2 * paneMargin(v.width, v.height);
  return Math.max(
    detailLimit(screenFrame({ ...v, width: pane }, 'pane'), pane, v.height),
    detailLimit(screenFrame({ ...v, width: inner }, 'terminal'), inner, v.height)
  );
}

function reconcile(v: ViewState): ViewState {
  const records = visibleItems(v);
  const found = records.findIndex((item) => item.id === v.selectedId);
  const at = found < 0 ? 0 : found;
  const height = Math.max(1, bodyHeight(v));
  const scroll = clamp(Math.max(at - height + 1, Math.min(at, v.scroll)), records.length - height);
  const focus = found < 0 && v.focus === 'detail' ? 'list' : v.focus;
  const next = { ...v, selectedId: records[at]?.id ?? null, scroll, focus };
  return {
    ...next,
    detailScroll: focus === 'detail' ? clamp(v.detailScroll, scrollLimit(next)) : 0,
  };
}

function open(v: ViewState, screen: Screen): ViewState {
  if (screen === v.screen || !screens.includes(screen)) return v;
  const { selectedId, focus, scroll, detailScroll } = v;
  return reconcile({
    ...v,
    screen,
    positions: { ...v.positions, [v.screen]: { selectedId, focus, scroll, detailScroll } },
    returnTo: screen === 'approvals' ? v.screen : null,
    ...(v.positions[screen] ?? defaultPosition(screen)),
  });
}

/**
 * From the newest query the selection moves along to the next one, also while
 * another tab is open. An older query, or details being read, stay put.
 */
function followNewest(v: ViewState, items: readonly ScreenItem[]): ViewState {
  const before = v.items.queries?.[0]?.id;
  const newest = items[0]?.id;
  if (!before || !newest || before === newest) return v;
  const follows = (at?: { selectedId: string | null; focus: string }) =>
    at?.selectedId === before && at.focus === 'list';
  if (v.screen === 'queries') return follows(v) ? { ...v, selectedId: newest, scroll: 0 } : v;
  const kept = v.positions.queries;
  return kept && follows(kept)
    ? {
        ...v,
        positions: { ...v.positions, queries: { ...kept, selectedId: newest, scroll: 0 } },
      }
    : v;
}

/** Apply one interaction, anchoring each viewport by record identity. */
export function reduce(state: ViewState, action: Action): ViewState {
  switch (action.type) {
    case 'resize':
      return reconcile({
        ...state,
        width: dimension(action.width),
        height: dimension(action.height),
      });
    case 'dismiss':
      return state.alerts?.[0] === action.id ? { ...state, alerts: state.alerts.slice(1) } : state;
    case 'refresh': {
      let alerts = state.alerts;
      if (action.screen === 'approvals') {
        const pending = new Set(action.items.map((item) => item.id));
        const old = new Set(state.items.approvals?.map((item) => item.id));
        alerts = [
          ...(alerts ?? []).filter((id) => pending.has(id)),
          ...[...pending].filter((id) => !old.has(id) && approvalId(id)),
        ];
      }
      return reconcile({
        ...(action.screen === 'queries' ? followNewest(state, action.items) : state),
        alerts,
        items: { ...state.items, [action.screen]: action.items },
        pendingCount: dimension(action.pendingCount ?? state.pendingCount),
      });
    }
    case 'open':
      return open(state, action.screen);
    case 'select':
      if (!visibleItems(state).some((item) => item.id === action.id)) return state;
      return reconcile({ ...state, selectedId: action.id, detailScroll: 0, focus: 'detail' });
    case 'move': {
      if (!Number.isSafeInteger(action.by)) return state;
      if (state.focus === 'detail')
        return reconcile({ ...state, detailScroll: state.detailScroll + action.by });
      const records = visibleItems(state);
      const index = records.findIndex((item) => item.id === state.selectedId);
      return reconcile({
        ...state,
        selectedId: records[clamp(index + action.by, records.length - 1)]?.id ?? null,
      });
    }
    case 'enter':
      return state.focus === 'list' && state.selectedId !== null
        ? { ...state, focus: 'detail' }
        : state;
    case 'back':
      if (state.focus === 'detail') return { ...state, focus: 'list', detailScroll: 0 };
      return state.returnTo ? open(state, state.returnTo) : state;
  }
}

/** Translate a pane press using the view that produced the button. */
export function pressAction(v: ViewState, id: string): Action | null {
  const screen = screens.find((s) => 'tab:' + s === id);
  if (screen) return { type: 'open', screen };
  if (/^row:\d+$/.test(id)) {
    const item = visibleItems(v)[Number(id.slice(4))];
    if (item) return { type: 'select', id: item.id };
  }
  return id.startsWith('key:') ? keyAction(v, id.slice(4)) : null;
}

/** Normalized navigation keys. Adapters keep ordinary text input in focused fields. */
export function keyAction(v: ViewState, key: string): Action | null {
  const at = screens.indexOf(v.screen);
  switch (key) {
    case 'a':
      return { type: 'open', screen: 'approvals' };
    case 'right':
    case 'tab':
      return { type: 'open', screen: screens[(at + 1) % screens.length]! };
    case 'left':
    case 'shift+tab':
      return { type: 'open', screen: screens[(at + screens.length - 1) % screens.length]! };
    case 'up':
    case 'k':
      return { type: 'move', by: -1 };
    case 'down':
    case 'j':
      return { type: 'move', by: 1 };
    case 'pageup':
    case 'pagedown':
      return { type: 'move', by: (key === 'pageup' ? -1 : 1) * Math.max(1, bodyHeight(v)) };
    case 'home':
    case 'end':
      return {
        type: 'move',
        by: key === 'home' ? -Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER,
      };
    case 'enter':
      return { type: 'enter' };
    case 'escape':
      return { type: 'back' };
    default:
      return /^[1-9]$/.test(key) && Number(key) <= screens.length
        ? { type: 'open', screen: screens[Number(key) - 1]! }
        : null;
  }
}
