import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLocalMedia } from '../src/media.js';
import { isSong } from '../src/music.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const local = await readLocalMedia(root);
const voices = local.voicesDirectory;
const publicCatalog = JSON.parse(await readFile(local.publicManifestPath, 'utf8'));
const privateManifestPath = join(voices, 'packs', 'local', 'private.json');
const privateCatalog = JSON.parse(await readFile(privateManifestPath, 'utf8'));
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const save = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
if (!Array.isArray(publicCatalog.clips) || !Array.isArray(privateCatalog.clips)) throw new Error('Invalid local voice catalog.');
await save(join(voices, 'packs', 'local', 'public.json'), publicCatalog);

const publicByHash = new Map();
for (const clip of publicCatalog.clips) publicByHash.set(await hash(join(voices, clip.file)), clip);
const privateByHash = new Map();
for (const clip of privateCatalog.clips) privateByHash.set(await hash(join(voices, clip.file)), clip);

const privateIds = new Set(privateCatalog.clips.map(clip => clip.id));
for (const clip of publicCatalog.clips) {
  if (privateIds.has(clip.id)) continue;
  privateCatalog.clips.push({ ...clip });
  privateIds.add(clip.id);
  privateByHash.set(await hash(join(voices, clip.file)), clip);
}
await save(privateManifestPath, privateCatalog);

for (const [id, title] of [['voice', '蓝小妹语音包'], ['acapella', '蓝小妹清唱包'], ['accompaniment', '蓝小妹伴奏歌包']]) {
  const directory = join(voices, 'packs', id);
  const media = join(directory, 'media');
  const items = [];
  const seen = new Set();
  for (const entry of await readdir(media, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(media, entry.name);
    const sha256 = await hash(file);
    if (seen.has(sha256)) continue;
    const clip = publicByHash.get(sha256);
    if (!clip) continue;
    const music = isSong(clip);
    if (music !== (id !== 'voice')) throw new Error(`Wrong media category: ${clip.label}`);
    seen.add(sha256);
    items.push({ id: clip.id, label: clip.label,
      group: id === 'acapella' ? '清唱' : id === 'accompaniment' ? '伴奏唱歌' : clip.group,
      kind: music ? 'music' : 'voice', music, random: !music && clip.random !== false,
      duration: clip.duration || 0, file: 'media/' + entry.name, sha256 });
  }
  await save(join(directory, 'pack.json'), { schemaVersion: 1, id, title, items });
}

for (const [id, title, directoryName] of [
  ['accompaniment', '私用伴奏歌曲', 'accompaniment'],
  ['acapella', '私用清唱', 'acapella'],
  ['voice', '私用语音', 'voice'],
]) {
  const directory = join(voices, 'packs', 'local', directoryName);
  const media = join(directory, 'media');
  const items = [];
  const seen = new Set();
  for (const entry of await readdir(media, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(media, entry.name);
    const sha256 = await hash(file);
    if (seen.has(sha256)) continue;
    const clip = privateByHash.get(sha256);
    if (!clip || publicByHash.has(sha256) || clip.file.startsWith('packs/local/unclassified/')) continue;
    seen.add(sha256);
    items.push({ id: clip.id, label: clip.label,
      group: id === 'acapella' ? '清唱' : id === 'accompaniment' ? '伴奏唱歌' : clip.group,
      kind: isSong(clip) ? 'music' : 'voice', music: isSong(clip), random: clip.random !== false,
      duration: clip.duration || 0, file: 'media/' + entry.name, sha256 });
  }
  await save(join(directory, 'pack.json'), { schemaVersion: 1, id, title, visibility: 'private', items });
}

const stickerMedia = join(voices, 'packs', 'stickers', 'media');
const stickers = [];
for (const entry of await readdir(stickerMedia, { withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const file = join(stickerMedia, entry.name);
  const number = /lanjie-(\d+)\./u.exec(entry.name)?.[1];
  stickers.push({ id: basename(entry.name, extname(entry.name)),
    label: number ? `表情 ${number}` : basename(entry.name, extname(entry.name)),
    file: 'media/' + entry.name, animated: extname(entry.name).toLowerCase() === '.gif', sha256: await hash(file) });
}
await save(join(voices, 'packs', 'stickers', 'pack.json'), {
  schemaVersion: 1, id: 'stickers', title: '蓝小妹表情包', items: stickers,
});

const publicHashes = new Set(publicByHash.keys());
for (const id of ['voice', 'acapella', 'accompaniment']) {
  const pack = JSON.parse(await readFile(join(voices, 'packs', id, 'pack.json'), 'utf8'));
  for (const item of pack.items) if (!publicHashes.has(item.sha256)) throw new Error(`Private media in public pack: ${item.label}`);
}
console.log(JSON.stringify({ public: publicCatalog.clips.length, private: privateCatalog.clips.length,
  publicVoice: JSON.parse(await readFile(join(voices, 'packs', 'voice', 'pack.json'), 'utf8')).items.length,
  publicAcapella: JSON.parse(await readFile(join(voices, 'packs', 'acapella', 'pack.json'), 'utf8')).items.length,
  publicAccompaniment: JSON.parse(await readFile(join(voices, 'packs', 'accompaniment', 'pack.json'), 'utf8')).items.length,
  stickers: stickers.length,
  privateExtras: privateCatalog.clips.length - publicCatalog.clips.length }));
