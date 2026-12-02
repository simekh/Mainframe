const SIZE = 32;

/**
 * Windows' taskbar mark for `count` cards waiting: the project list's count, in the same warning colour, made solid so
 * it reads on any taskbar; `9+` above nine. A 32 px PNG data URL, which Windows shows at 16 px (or more on a scaled screen).
 */
export function drawOverlay(count: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d')!;
  const css = getComputedStyle(document.documentElement);
  ctx.fillStyle = css.getPropertyValue('--warning').trim();
  ctx.beginPath();
  ctx.arc(SIZE / 2, SIZE / 2, SIZE / 2, 0, Math.PI * 2);
  ctx.fill();
  const text = count > 9 ? '9+' : String(count);
  ctx.fillStyle = css.getPropertyValue('--bg').trim();
  ctx.font = `700 ${text.length > 1 ? 17 : 21}px ${css.getPropertyValue('--font-ui')}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, SIZE / 2, SIZE / 2 + 1);
  return canvas.toDataURL('image/png');
}
