export type BaleMiniAppConfig = {
  bot_username: string;
  target_url: string;
  button_text: string;
  short_name: string;
};
export type MiniAppMode = '' | 'fullscreen' | 'compact';
export type MiniAppAudience = 'private' | 'group';
export const EMPTY_MINI_APP: BaleMiniAppConfig = {
  bot_username: '', target_url: '', button_text: 'باز کردن اسپارک', short_name: '',
};

// The project deliberately accepts a clean, public HTTPS address only. This
// is an operator-entered label/target, not a server-side fetch destination.
export function normalizeMiniAppConfig(raw: BaleMiniAppConfig): BaleMiniAppConfig {
  const bot_username = raw.bot_username.trim().replace(/^@/, '');
  const target_url = raw.target_url.trim();
  const button_text = raw.button_text.trim();
  const short_name = raw.short_name.trim();
  if (!/^[A-Za-z0-9_]{1,64}$/.test(bot_username)) throw new Error('BOT_USERNAME');
  if (short_name && !/^[A-Za-z0-9_]{1,64}$/.test(short_name)) throw new Error('SHORT_NAME');
  if (!button_text || Array.from(button_text).length > 20 || /[\u0000-\u001f\u007f]/.test(button_text)) throw new Error('BUTTON_TEXT');
  if (target_url.length > 512 || !/^https:\/\/(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}(?:\/[-A-Za-z0-9._~/]*)?$/.test(target_url)) throw new Error('TARGET_URL');
  const normalized = target_url.includes('/', 8) ? target_url : target_url + '/';
  return { bot_username, target_url: normalized, button_text, short_name };
}

export function buildBaleMiniAppPreview(raw: BaleMiniAppConfig, startParam = '', mode: MiniAppMode = '', audience: MiniAppAudience = 'private') {
  const config = normalizeMiniAppConfig(raw);
  if (!/^[A-Za-z0-9_-]{0,64}$/.test(startParam)) throw new Error('START_PARAM');
  if (mode !== '' && mode !== 'fullscreen' && mode !== 'compact') throw new Error('MODE');
  if (audience !== 'private' && audience !== 'group') throw new Error('AUDIENCE');
  const bot = 'https://ble.ir/' + config.bot_username;
  const direct = bot + (config.short_name ? '/' + config.short_name : '');
  const query = startParam ? 'startapp=' + encodeURIComponent(startParam) : 'startapp';
  // Documentation supports mode for the main MiniApp; do not extend it to named links.
  const link = direct + '?' + query + (!config.short_name && mode ? '&mode=' + mode : '');
  const button = audience === 'private'
    ? { text: config.button_text, web_app: { url: config.target_url } }
    : { text: config.button_text, url: link };
  return {
    link,
    botLink: bot,
    groupLink: bot + '?startgroup',
    startLink: bot + '?start',
    // No implicit sending: this JSON is a preview only.
    inlineKeyboard: { inline_keyboard: [[button]] },
    replyKeyboard: audience === 'private' ? { keyboard: [[button]] } : null,
  };
}
