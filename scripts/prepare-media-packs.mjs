import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { isSong } from '../src/music.js';
import { readLocalMedia } from '../src/media.js';

const root = join(import.meta.dirname, '..');
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const local = await readLocalMedia(root);
if (local) {
  await import('./prepare-local-media-catalogs.mjs');
  const library = join(local.mediaPool, '..');
  const publicManifest = JSON.parse(await readFile(local.publicManifestPath, 'utf8'));
  const publicFiles = new Map();
  for (const clip of publicManifest.clips) {
    const digest = await hash(join(local.voicesDirectory, clip.file));
    publicFiles.set(digest, clip);
  }
  for (const id of ['voice', 'acapella', 'accompaniment', 'stickers']) {
    const source = join(local.voicesDirectory, 'packs', id);
    const pack = JSON.parse(await readFile(join(source, 'pack.json'), 'utf8'));
    for (const item of pack.items) {
      if (!/^media\/[^/\\:]+$/u.test(item.file) || !/^[a-f0-9]{64}$/u.test(item.sha256)) {
        throw new Error('Invalid media pack entry.');
      }
      const canonical = join(source, item.file);
      if (await hash(canonical) !== item.sha256) throw new Error('Shared media hash mismatch: ' + item.label);
      if (id !== 'stickers') {
        const clip = publicFiles.get(item.sha256);
        const belongs = clip && isSong(clip) === (id !== 'voice');
        if (!belongs) throw new Error('Private or miscategorized media found in public pack: ' + item.label);
        const group = id === 'acapella' ? '清唱' : id === 'accompaniment' ? '伴奏唱歌' : clip.group;
        if (item.id !== clip.id || item.label !== clip.label || item.group !== group) {
          throw new Error('Public pack metadata is stale: ' + item.label);
        }
      }
    }
  }
  console.log('Shared media pack catalogs and files verified.');
  process.exit(0);
}
const output = join(root, 'assets', 'media-packs');
const artifact = join(root, 'artifacts');
const voiceRoot = join(root, 'assets', 'voices');
const voiceManifest = JSON.parse(await readFile(join(voiceRoot, 'manifest.json'), 'utf8'));
const stickerCatalog = JSON.parse(await readFile(join(artifact, 'sticker-import.json'), 'utf8'));
const utf8 = 'utf8';
const safeName = value => value.normalize('NFKC').replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_')
  .replace(/\s+/gu, ' ').replace(/[. ]+$/u, '').slice(0, 90) || 'media';

async function filesBelow(directory) {
  const rows = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) rows.push(...await filesBelow(file));
    else if (entry.isFile()) rows.push(file);
  }
  return rows;
}

async function makePack(id, title, items) {
  const directory = join(output, id);
  const mediaDirectory = join(directory, 'media');
  await mkdir(mediaDirectory, { recursive: true });
  const usedNames = new Set();
  const packed = [];
  for (const item of items) {
    const extension = extname(item.source).toLowerCase();
    let filename = safeName(item.label) + extension;
    if (usedNames.has(filename.toLocaleLowerCase('en-US'))) filename = safeName(item.label + ' ' + item.id.slice(-8)) + extension;
    let suffix = 2;
    while (usedNames.has(filename.toLocaleLowerCase('en-US'))) filename = safeName(item.label).slice(0, 80) + ' ' + suffix++ + extension;
    usedNames.add(filename.toLocaleLowerCase('en-US'));
    const destination = join(mediaDirectory, filename);
    await copyFile(item.source, destination);
    const { source: _source, ...metadata } = item;
    let duration = metadata.duration;
    if (!duration) duration = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1', item.source], { encoding: 'utf8', windowsHide: true }).trim());
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('无法读取音频时长：' + item.source);
    packed.push({ ...metadata, duration, file: 'media/' + filename, sha256: await hash(destination) });
  }
  for (const file of await readdir(mediaDirectory, { withFileTypes: true })) {
    if (file.isFile() && !usedNames.has(file.name.toLocaleLowerCase('en-US'))) await rm(join(mediaDirectory, file.name));
  }
  const pack = { schemaVersion: 1, id, title, items: packed };
  await writeFile(join(directory, 'pack.json'), JSON.stringify(pack, null, 2) + '\n', utf8);
  return packed;
}

const canonicalByHash = new Map();
for (const clip of voiceManifest.clips) {
  const path = join(voiceRoot, clip.file);
  canonicalByHash.set(await hash(path), { ...clip, source: path });
}

const artifactDirectories = await readdir(artifact, { withFileTypes: true });
const singerFolder = artifactDirectories.find(entry => entry.isDirectory() && entry.name.startsWith('11.24'));
const voiceFolder = artifactDirectories.find(entry => entry.isDirectory() && entry.name.includes('语音包'));
const extraFolder = artifactDirectories.find(entry => entry.isDirectory() && entry.name === 'lan');
if (!singerFolder || !voiceFolder) throw new Error('找不到蓝姐语音包或 11.24-11.25 新歌目录。');
const singerFiles = await filesBelow(join(artifact, singerFolder.name));
const sourceVoiceFiles = await filesBelow(join(artifact, voiceFolder.name));
const extraFiles = extraFolder ? await filesBelow(join(artifact, extraFolder.name)) : [];
const reviewedAcapella = JSON.parse(await readFile(join(artifact, '清唱已核对.json'), utf8).catch(error => {
  if (error.code === 'ENOENT') return '{}';
  throw error;
}));
const playerCategories = JSON.parse(await readFile(join(artifact, 'music-category-map.json'), utf8).catch(error => {
  if (error.code === 'ENOENT') return '{}';
  throw error;
}));
const reviewedSources = [...canonicalByHash].filter(([digest]) => Object.hasOwn(reviewedAcapella, digest))
  .map(([, clip]) => clip.source);
const categorizedSources = [...canonicalByHash].filter(([digest, clip]) => Object.hasOwn(playerCategories, digest) || clip.group === '伴奏唱歌')
  .map(([, clip]) => clip.source);
const audioFiles = [...singerFiles, ...sourceVoiceFiles, ...extraFiles, ...reviewedSources, ...categorizedSources]
  .filter(file => /\.(?:mp3|m4a|wav|ogg)$/iu.test(file));
const acapella = [], accompaniment = [], uncertain = [];
const voiceItemsFromArtifacts = [];
// Retired recordings may still exist in the original downloads.
const knownHashes = new Set([
  '695aacd1ba706a84d27ff7737bb8704e22f255c1147d3171b65ef8b04d754ab6',
  'ffacd005b920c32e6132bc1bf013d301fa0dc8d842708b935d86a490b28d8e22',
  '83e84b964a712b5877b276dd62e509aed39364f1a6a50a53e52ea4915e1a8dce',
  'e8fbe906b3328b863e1316b3123ed26913a50796bc8f30fab8d3293aa2a8d0ad',
  '1ee23b7b12cf57e6feb91b2b9118eaef30e7c6f10f162778b545bf73a49893d9',
]);

for (const source of audioFiles) {
  const digest = await hash(source);
  if (knownHashes.has(digest)) continue;
  const relativeSource = relative(artifact, source).replaceAll('\\', '/');
  const fileName = basename(source);
  const canonical = canonicalByHash.get(digest);
  const reviewedLabel = Object.hasOwn(reviewedAcapella, digest) ? reviewedAcapella[digest] : undefined;
  const playerCategory = playerCategories[digest]?.category;
  if (['神曲', '神哈', '神串'].includes(playerCategory) || canonical?.group === '伴奏唱歌') {
    const categoryEntry = playerCategories[digest];
    accompaniment.push({ id: canonical?.id || 'song_' + digest.slice(0, 24), label: categoryEntry?.label || canonical.label,
      group: '伴奏唱歌', kind: 'music', music: true, random: false, duration: canonical?.duration || 0,
      source: canonical?.source || source });
    knownHashes.add(digest);
  } else if (playerCategory === '神诵') {
    const categoryEntry = playerCategories[digest];
    if (!canonical || isSong(canonical)) {
      voiceItemsFromArtifacts.push({ id: 'voice_' + digest.slice(0, 24), label: categoryEntry.label, group: '神诵之声',
        kind: 'voice', music: false, random: false, duration: 0, source: canonical?.source || source });
    }
    knownHashes.add(digest);
  } else if (playerCategory === '娅曲') {
    knownHashes.add(digest);
  } else if (reviewedLabel) {
    const label = (reviewedLabel || canonical?.label || basename(fileName, extname(fileName))).trim().replace(/^清唱\s*/iu, '')
      .replace(/^I really want to stay at you house$/iu, 'I Really Want to Stay at Your House');
    acapella.push({ id: canonical?.id || 'acapella_' + digest.slice(0, 24), label, group: '清唱',
      kind: 'music', music: true, random: false, duration: canonical?.duration || 0, source: canonical?.source || source });
    knownHashes.add(digest);
  } else if (relativeSource.includes('蓝姐清唱小合集/') || /^清唱\s*/iu.test(fileName)) {
    const label = (canonical?.label || basename(fileName, extname(fileName))).trim().replace(/^清唱\s*/iu, '');
    acapella.push({ id: canonical?.id || 'acapella_' + digest.slice(0, 24), label, group: '清唱',
      kind: 'music', music: true, random: false, duration: canonical?.duration || 0, source: canonical?.source || source });
    knownHashes.add(digest);
  } else if (/带\s*伴奏/iu.test(fileName)) {
    const label = (canonical?.label || basename(fileName, extname(fileName))).trim().replace(/\s+带伴奏$/u, '');
    accompaniment.push({ id: canonical?.id || 'backing_' + digest.slice(0, 24), label,
      group: '伴奏唱歌', kind: 'music', music: true, random: false, duration: canonical?.duration || 0,
      source: canonical?.source || source });
    knownHashes.add(digest);
  } else if (!canonical && singerFiles.includes(source)) {
    uncertain.push({ label: fileName.replace(/\.[^.]+$/u, ''), source: relativeSource, category: 'songs' });
    knownHashes.add(digest);
  } else if (extraFiles.includes(source) && !canonical && /^(凑凑|叮叮叮|哈气|好汉歌？|老吴|咩咩|亲亲|唐笑|我请问了|我圈一下怎么了)\.mp3$/u.test(fileName)) {
    const label = fileName.replace(/\.[^.]+$/u, '');
    voiceItemsFromArtifacts.push({ id: 'voice_' + digest.slice(0, 24), label, group: '我的语音',
      kind: 'voice', music: false, random: true, duration: 0, source });
    knownHashes.add(digest);
  } else if (extraFiles.includes(source) && !canonical && fileName !== '二倍速版.mp3') {
    uncertain.push({ label: fileName.replace(/\.[^.]+$/u, ''), source: relativeSource });
  }
}

const voiceItems = voiceManifest.clips.filter(clip => !isSong(clip))
  .map(clip => ({ ...clip, kind: 'voice', music: false, source: join(voiceRoot, clip.file) }));
voiceItems.push(...voiceItemsFromArtifacts);
const voiceHashes = new Set();
const uniqueVoiceItems = [];
for (const item of voiceItems) {
  const digest = await hash(item.source);
  if (voiceHashes.has(digest)) continue;
  voiceHashes.add(digest);
  uniqueVoiceItems.push(item);
}
voiceItems.splice(0, voiceItems.length, ...uniqueVoiceItems);
const trimmedVoice = join(artifact, '待确认音频', '二倍速版-前5秒.mp3');
try {
  const digest = await hash(trimmedVoice);
  if (!voiceItems.some(item => item.id === 'voice_' + digest.slice(0, 24))) {
    voiceItems.push({ id: 'voice_' + digest.slice(0, 24), label: '二倍速版（前5秒）', group: '我的语音',
      kind: 'voice', music: false, random: true, duration: 5, source: trimmedVoice });
  }
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const voicePacked = await makePack('voice', '蓝小妹语音包', voiceItems);
const acapellaPacked = await makePack('acapella', '蓝小妹清唱包', acapella);
const accompanimentPacked = await makePack('accompaniment', '蓝小妹伴奏唱歌包', accompaniment);

const stickers = [];
const stickerDirectory = join(output, 'stickers');
await mkdir(join(stickerDirectory, 'media'), { recursive: true });
for (const entry of stickerCatalog) {
  const source = join(root, 'assets', 'stickers', entry.file);
  const file = 'media/' + entry.file;
  await copyFile(source, join(stickerDirectory, file));
  stickers.push({ id: basename(entry.file, extname(entry.file)), label: `表情 ${String(entry.number).padStart(3, '0')}`, file,
    animated: extname(source).toLowerCase() === '.gif', sha256: await hash(source) });
}
await writeFile(join(stickerDirectory, 'pack.json'), JSON.stringify({
  schemaVersion: 1, id: 'stickers', title: '蓝小妹表情包', items: stickers,
}, null, 2) + '\n', utf8);

const confirmed = new Set([...acapellaPacked, ...accompanimentPacked].map(item => item.id));
for (const clip of voiceManifest.clips.filter(isSong)) {
  if (confirmed.has(clip.id)) continue;
  uncertain.push({ label: clip.label, source: 'assets/voices/' + clip.file, category: 'songs' });
}
const review = ['# 待确认音频', '', '这些音频的文件信息和音乐播放器分类都没有给出清唱或伴奏类型，暂不加入清唱包或伴奏唱歌包。原始文件与现有主素材库均保留。', '',
  ...uncertain.flatMap(item => ['- ' + item.label, '  来源：' + item.source]), '',
].join('\n');
await writeFile(join(artifact, '待确认音频.md'), review, utf8);
console.log(JSON.stringify({ voice: voicePacked.length, acapella: acapellaPacked.length,
  accompaniment: accompanimentPacked.length, stickers: stickers.length, review: uncertain.length }, null, 2));
