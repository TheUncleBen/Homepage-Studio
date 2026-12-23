import { appearanceConfig, appearanceTokens, applyPlatformDefaults } from '../homepage/src/components/studio/appearance.mjs';

export const ICON_HOST = 'https://cdn.jsdelivr.net';
const ICON_SETS = { mdi: `${ICON_HOST}/npm/@mdi/svg@latest/svg/`, si: `${ICON_HOST}/npm/simple-icons@latest/icons/` };
const NAME = /^[a-z0-9][a-z0-9._-]{0,99}$/i;

export function previewIcon(value) {
  if (typeof value !== 'string') return null;
  const icon = value.trim();
  if (!icon || /^(?:https?:|\/)/i.test(icon)) return null;
  const prefix = icon.split('-')[0];
  if (prefix === 'sh') {
    const extension = icon.endsWith('.svg') ? 'svg' : icon.endsWith('.webp') ? 'webp' : 'png';
    const name = icon.replace('sh-', '').replace('.svg', '').replace('.png', '').replace('.webp', '');
    return NAME.test(name) ? { src: `${ICON_HOST}/gh/selfhst/icons@main/${extension}/${name}.${extension}`, mask: false } : null;
  }
  if (ICON_SETS[prefix]) {
    const name = icon.replace(`${prefix}-`, '').replace('.svg', '').replace(/-#[a-f0-9]{6}$/i, '');
    return NAME.test(name) ? { src: `${ICON_SETS[prefix]}${name}.svg`, mask: true } : null;
  }
  const name = icon.replace(/\.(?:svg|webp|png)$/, '');
  return NAME.test(name) ? { src: `/studio-icons/webp/${encodeURIComponent(name)}.webp`, mask: false } : null;
}

const TOKENS = ['bg', 'surface', 'raised', 'text', 'muted', 'line', 'accent', 'accent-soft'];

export function dashboardPreview(state, platform) {
  const settings = applyPlatformDefaults(state.settingsConfig ?? {}, platform);
  const pick = dark => { const { tokens } = appearanceTokens(settings, dark); return Object.fromEntries(TOKENS.map(name => [name, tokens[name]])); };
  const mode = appearanceConfig(settings).mode;
  const services = new Map((state.services ?? []).map(service => [service.id, service]));
  const bookmarks = new Map((state.bookmarks ?? []).map(bookmark => [bookmark.id, bookmark]));
  const iconOf = panel => {
    if (panel.kind === 'bookmark') return previewIcon(bookmarks.get(panel.id)?.config?.icon);
    if (panel.kind === 'service' || panel.kind === 'serviceWidget') return previewIcon(services.get(panel.nativeLocator?.serviceId)?.config?.icon);
    return null;
  };
  const whole = state.board ?? { columns: 24, pages: [{ id: 'home' }], panels: [], stacks: [] };
  const first = whole.pages?.[0]?.id;
  const onFirst = item => !first || (item.pageId ?? first) === first;
  const board = { ...whole, panels: whole.panels.filter(onFirst), stacks: whole.stacks.filter(onFirst) };
  const byId = new Map(board.panels.map(panel => [panel.id, panel]));
  const stacked = new Set(board.stacks.flatMap(stack => stack.panelIds));
  const unit = (rect, panel, count = 1) => ({ x: rect.x, y: rect.y, w: rect.w, h: rect.h, title: String(panel?.title ?? '').slice(0, 120), icon: panel ? iconOf(panel) : null, count });
  const units = [
    ...board.panels.filter(panel => !stacked.has(panel.id)).map(panel => unit(panel.rect, panel)),
    ...board.stacks.map(stack => unit(stack.rect, byId.get(stack.panelIds[0]), stack.panelIds.length)),
  ].sort((a, b) => a.y - b.y || a.x - b.x);
  return {
    mode,
    tokens: mode === 'system' ? { dark: pick(true), light: pick(false) } : { [mode]: pick(mode === 'dark') },
    columns: board.columns ?? 24,
    rows: Math.max(0, ...units.map(item => item.y + item.h)),
    units,
  };
}
