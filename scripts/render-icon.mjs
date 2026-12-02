// Renders the logo's PNG and Windows ICO from its SVGs, with the Electron Mainframe already has (Electron reads no
// SVG). Run it after changing resources/icon.svg or icon-small.svg, and commit what it writes:
//   npx electron scripts/render-icon.mjs
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, BrowserWindow, nativeImage } from 'electron';

const dir = join(import.meta.dirname, '..', 'resources');
// The small drawing up to 32 px, the full one above.
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 256];
const SMALL_UP_TO = 32;

// A throwaway profile, so the run leaves nothing in Electron's default folder.
const profile = mkdtempSync(join(tmpdir(), 'mainframe-render-icon-'));
app.setPath('userData', profile);
app.dock?.hide();

/** One ICO holding a PNG per size (Windows reads PNG entries since Vista). */
function ico(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach(({ size, data }, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, at);
    header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(data.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...pngs.map((p) => p.data)]);
}

app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ show: false });
    await win.loadURL('about:blank');
    const render = async (file, size) => {
      // Sized in the SVG itself, so the browser draws it at that size instead of scaling a smaller picture up.
      const svg = readFileSync(join(dir, file), 'utf8').replace('<svg ', `<svg width="${size}" height="${size}" `);
      const url = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
      const png = await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = ${size};
          canvas.getContext('2d').drawImage(img, 0, 0, ${size}, ${size});
          resolve(canvas.toDataURL('image/png'));
        };
        img.onerror = () => reject(new Error('could not draw ${file}'));
        img.src = ${JSON.stringify(url)};
      })`);
      return Buffer.from(png.split(',')[1], 'base64');
    };
    writeFileSync(join(dir, 'icon.png'), await render('icon.svg', 1024));
    const pngs = [];
    for (const size of ICO_SIZES) pngs.push({ size, data: await render(size <= SMALL_UP_TO ? 'icon-small.svg' : 'icon.svg', size) });
    writeFileSync(join(dir, 'icon.ico'), ico(pngs));
    if (nativeImage.createFromPath(join(dir, 'icon.png')).isEmpty()) throw new Error('icon.png does not load');
    console.log(`Wrote icon.png and icon.ico (${ICO_SIZES.join(', ')}) in ${dir}`);
    app.exit(0);
  } catch (err) {
    console.error(err);
    app.exit(1);
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});
