// Imports incoming audio into the public catalog by default.
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, relative, extname, basename, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readLocalMedia, storeMediaFile } from '../src/media.js';
import { isSong } from '../src/music.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const source = process.argv[2] ? resolve(process.argv[2]) : join(root, '..', 'workspace', 'incoming', 'voice');
const media = await readLocalMedia(root);
const target = media.voicesDirectory;
const manifestPath = media.publicManifestPath;
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const privatePath = join(target, 'packs', 'local', 'private.json');
const privateManifest = JSON.parse(await readFile(privatePath, 'utf8'));
const existing = [...manifest.clips, ...privateManifest.clips];
const byLabel = new Map();
for (const clip of existing) {
  const key = clip.label.trim().toLocaleLowerCase();
  if (!byLabel.has(key)) byLabel.set(key, clip);
}
const byHash = new Map();
for (const clip of existing) {
  const path = join(target, clip.file);
  const digest = createHash('sha256').update(await readFile(path)).digest('hex');
  if (!byHash.has(digest)) byHash.set(digest, clip);
}
const imported = [];

async function walk(directory) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, item.name);
    if (item.isDirectory()) { await walk(path); continue; }
    if (!/\.(mp3|wav|ogg|m4a)$/iu.test(item.name)) continue;

    const relativeName = relative(source, path).replaceAll('\\', '/');
    const metadata = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries',
      'stream=codec_name:format=duration', '-of', 'json', path], { encoding: 'utf8', windowsHide: true }));
    if (!metadata.streams?.length) throw new Error(`No audio stream: ${relativeName}`);
    const duration = Number(metadata.format?.duration);
    if (!Number.isFinite(duration) || duration <= 0) throw new Error(`Invalid audio duration: ${relativeName}`);
    const label = basename(path, extname(path)).trim();
    const digest = createHash('sha256').update(await readFile(path)).digest('hex');
    const match = byHash.get(digest) || byLabel.get(label.toLocaleLowerCase());
    if (match && byHash.has(digest)) continue;

    const namedGroup = relativeName.includes('/') ? relativeName.split('/')[0] : '';
    const category = namedGroup === '清唱' || match?.group === '清唱' ? 'acapella'
      : ['唱歌', '歌曲', '伴奏唱歌', '伴奏歌曲'].includes(namedGroup) || isSong(match || {}) || duration > 30
        ? 'accompaniment' : 'voice';
    const group = category === 'acapella' ? '清唱'
      : category === 'accompaniment' ? '伴奏唱歌' : '常用语音';
    const id = match?.id || `${category === 'voice' ? 'voice' : 'song'}_mark_${digest.slice(0, 24)}`;
    const file = `packs/${category}/media/${basename(path)}`;
    const destination = join(target, file);
    await mkdir(join(destination, '..'), { recursive: true });
    try { await storeMediaFile(path, destination, media.mediaPool); }
    catch (error) {
      if (error.code !== 'EEXIST' || createHash('sha256').update(await readFile(destination)).digest('hex') !== digest) throw error;
    }
    imported.push({ id, label: match?.label || label, file, group,
      text: match?.text || '', duration: Math.round(duration * 1000) / 1000,
      random: category === 'voice' && (match?.random ?? true), music: category !== 'voice' });
    byHash.set(digest, imported.at(-1));
  }
}

await walk(source);
const replacements = new Map(imported.map(clip => [clip.id, clip]));
const updated = new Set();
for (const clip of imported) {
  if (!updated.has(clip.id)) updated.add(clip.id);
}
const publicClips = manifest.clips.map(clip => replacements.get(clip.id) || clip);
for (const clip of imported) if (!publicClips.some(row => row.id === clip.id)) publicClips.push(clip);
const privateClips = privateManifest.clips.map(clip => replacements.get(clip.id) || clip);
for (const clip of imported) if (!privateClips.some(row => row.id === clip.id)) privateClips.push(clip);
await writeFile(manifestPath, JSON.stringify({ ...manifest, clips: publicClips }, null, 2) + '\n', 'utf8');
await writeFile(privatePath, JSON.stringify({ ...privateManifest, clips: privateClips }, null, 2) + '\n', 'utf8');
await import('./prepare-local-media-catalogs.mjs');

const userDataRoots = [
  join(process.env.APPDATA, 'lanxiaomei-desktop-pet'),
  join(process.env.APPDATA, 'lanxiaomei-desktop-pet-private'),
];
for (const directory of userDataRoots) {
  const libraryPath = join(directory, 'media-library.json');
  const preferencesPath = join(directory, 'preferences.json');
  const library = JSON.parse(await readFile(libraryPath, 'utf8'));
  const preferences = JSON.parse(await readFile(preferencesPath, 'utf8'));
  for (const clip of imported) {
    const kind = clip.music ? 'music' : 'voice';
    const section = library[kind];
    const category = clip.music ? '神曲' : clip.group;
    section.items[clip.id] = { label: clip.label, category };
    if (!section.groups.includes(category)) section.groups.push(category);
    const playlist = preferences[clip.music ? 'musicPlaylist' : 'voicePlaylist'];
    if (Array.isArray(playlist.ids) && !playlist.ids.includes(clip.id)) playlist.ids.push(clip.id);
  }
  await writeFile(libraryPath, JSON.stringify(library, null, 2) + '\n', 'utf8');
  await writeFile(preferencesPath, JSON.stringify(preferences, null, 2) + '\n', 'utf8');
}

console.log(JSON.stringify({ imported: imported.length,
  songs: imported.filter(clip => clip.music).length,
  voices: imported.filter(clip => !clip.music).length,
  source, defaultVisibility: 'public' }, null, 2));
