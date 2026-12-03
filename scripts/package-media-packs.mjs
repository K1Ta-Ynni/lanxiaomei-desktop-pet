import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { readLocalMedia } from '../src/media.js';
import { audioDigest } from '../src/audio-normalizer.js';

if (process.platform !== 'win32') throw new Error('Media pack ZIP packaging requires Windows.');
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const local = await readLocalMedia(root);
if (local) await import('./prepare-local-media-catalogs.mjs');
const publicManifest = local
  ? JSON.parse(await readFile(local.publicManifestPath, 'utf8'))
  : null;
const publicHashes = new Set();
if (local) {
  for (const clip of publicManifest.clips) publicHashes.add(await audioDigest(join(local.voicesDirectory, clip.file)));
}
const dist = local ? resolve(root, '..', 'dist', 'media-packs') : join(root, 'dist', 'media-packs');
await mkdir(dist, { recursive: true });
const quote = value => "'" + value.replaceAll("'", "''") + "'";
const availablePacks = ['voice', 'acapella', 'accompaniment', 'stickers'];
const requestedPacks = process.argv.slice(2);
if (requestedPacks.some(id => !availablePacks.includes(id)) || new Set(requestedPacks).size !== requestedPacks.length) {
  throw new Error('Choose one or more valid pack names: ' + availablePacks.join(', '));
}
for (const id of requestedPacks.length ? requestedPacks : availablePacks) {
  const source = local ? join(local.voicesDirectory, 'packs', id) : join(root, 'assets', 'media-packs', id);
  const pack = JSON.parse(await readFile(join(source, 'pack.json'), 'utf8'));
  const folderName = `lanxiaomei-media-${id}-v${version}`;
  const name = folderName + '.zip';
  const output = join(dist, name);
  const build = await mkdtemp(join(dist, 'build-'));
  try {
    const folder = join(build, folderName);
    await mkdir(join(folder, 'media'), { recursive: true });
    await copyFile(join(source, 'pack.json'), join(folder, 'pack.json'));
    for (const item of pack.items) {
      if (!/^media\/[^/\\:]+$/u.test(item.file)) throw new Error('Invalid pack media path.');
      if (!/^[a-f0-9]{64}$/u.test(item.sha256)) throw new Error('Invalid pack hash.');
      if (local && id !== 'stickers' && !publicHashes.has(item.sha256)) {
        throw new Error('Refusing to publish private or unlisted media: ' + item.label);
      }
      const file = join(source, item.file);
      if (await audioDigest(file) !== item.sha256) throw new Error('素材内容校验失败 ' + item.label);
      await copyFile(file, join(folder, item.file));
    }
    const guide = [
      pack.title, '',
      '新版桌宠：在蓝神のLivehouse 中打开对应的素材页，选择安装素材包 ZIP。',
      '旧版桌宠：解压后，在对应的素材页批量导入 media 中的音频或图片。',
      '素材来源：蓝世_1967，由项目维护者整理。', '',
    ].join('\r\n');
    await writeFile(join(folder, '使用说明.txt'), '\uFEFF' + guide, 'utf8');
    const temporaryZip = join(build, name);
    const command = `Compress-Archive -LiteralPath ${quote(folder)} -DestinationPath ${quote(temporaryZip)} -CompressionLevel Optimal`;
    const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { stdio: 'inherit', windowsHide: true });
    if (result.status !== 0) throw new Error(`Failed to package ${id}.`);
    const sha256 = await audioDigest(temporaryZip);
    await rm(output, { force: true });
    await rm(output + '.sha256', { force: true });
    await rename(temporaryZip, output);
    await writeFile(output + '.sha256', `${sha256}  ${name}\n`, 'utf8');
    console.log(JSON.stringify({ id, items: pack.items.length, zip: output, size: (await stat(output)).size, sha256 }));
  } finally {
    await rm(build, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
