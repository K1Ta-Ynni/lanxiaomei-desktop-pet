import { copyFile, link, lstat, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { MAX_AUDIO_ITEMS } from './playlist.js';
import { audioDigest } from './audio-normalizer.js';

export async function readLocalMedia(root) {
  const config = await readFile(join(root, 'media.local.json'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (config === undefined) return undefined;
  const value = JSON.parse(config.replace(/^\uFEFF/u, ''));
  if (typeof value.files !== 'string' || !value.files) {
    throw new Error('media.local.json 需要配置素材文件库。');
  }
  const mediaPool = resolve(root, value.files);
  const voicesDirectory = resolve(root, value.voices || 'assets/voices');
  const publicManifestPath = resolve(root, value.publicManifest || join(value.voices || 'assets/voices', 'manifest.json'));
  const manifestPath = resolve(root, value.manifest || publicManifestPath);
  const stickersDirectory = resolve(root, value.stickers || join(voicesDirectory, 'packs', 'stickers', 'media'));
  const localStickersDirectory = value.localStickers ? resolve(root, value.localStickers) : undefined;
  const loudnessDirectory = value.loudness ? resolve(root, value.loudness) : voicesDirectory;
  await Promise.all([lstat(manifestPath), lstat(publicManifestPath), lstat(stickersDirectory), lstat(mediaPool)]);
  return { voicesDirectory, manifestPath, publicManifestPath, stickersDirectory, localStickersDirectory, loudnessDirectory, mediaPool };
}

export async function storeMediaFile(source, destination, mediaPool) {
  if (!mediaPool) return copyFile(source, destination, 1);
  const temporary = join(mediaPool, '.' + randomUUID() + '.tmp');
  try {
    await copyFile(source, temporary, 1);
    const digest = await audioDigest(temporary);
    const stored = join(mediaPool, digest + extname(destination).toLowerCase());
    await link(temporary, stored).catch(async error => {
      if (error.code !== 'EEXIST') throw error;
      if (await audioDigest(stored) !== digest) throw new Error('共享素材文件校验失败。');
    });
    await link(stored, destination);
  } finally {
    await unlink(temporary).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

export async function prepareMedia({ root, userData, packaged }) {
  const bundled = join(root, 'assets', 'voices');
  if (!packaged) {
    const local = await readLocalMedia(root);
    if (local) return local;
    const categorizedStickers = join(bundled, 'packs', 'stickers', 'media');
    const categorized = await lstat(categorizedStickers).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (categorized) return {
      voicesDirectory: bundled,
      manifestPath: join(bundled, 'manifest.json'),
      stickersDirectory: categorizedStickers,
      localStickersDirectory: join(bundled, 'packs', 'local', 'stickers'),
      loudnessDirectory: bundled,
    };
    const legacy = await lstat(bundled).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (legacy) return { voicesDirectory: bundled, stickersDirectory: join(root, 'assets', 'stickers') };
  }
  const directory = join(userData, 'media');
  for (const kind of ['voices', 'stickers']) {
    const target = join(directory, kind);
    await mkdir(target, { recursive: true });
    // Adopt recordings/images from older portable installs, retaining user changes.
    await copyMissing(join(root, 'assets', kind), target);
  }
  await mergeVoiceManifest(join(root, 'assets', 'voices'), join(directory, 'voices'));
  return { voicesDirectory: join(directory, 'voices'), stickersDirectory: join(directory, 'stickers') };
}

async function copyMissing(source, destination) {
  await mkdir(destination, { recursive: true });
  let entries;
  try { entries = await readdir(source, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const entry of entries) {
    const from = join(source, entry.name), to = join(destination, entry.name);
    let existing;
    try { existing = await lstat(to); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (entry.isDirectory() && (!existing || (existing.isDirectory() && !existing.isSymbolicLink()))) await copyMissing(from, to);
    else if (entry.isFile() && !existing) await copyFile(from, to, 1);
  }
}

async function mergeVoiceManifest(source, destination) {
  let bundled, current;
  const manifest = join(destination, 'manifest.json');
  try {
    bundled = JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8'));
    current = JSON.parse(await readFile(manifest, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return;
    throw error;
  }
  if (!Array.isArray(bundled.clips) || !Array.isArray(current.clips) || current.clips.length > MAX_AUDIO_ITEMS) return;
  const ids = new Set(current.clips.map(clip => clip?.id));
  const additions = bundled.clips.filter(clip => typeof clip?.id === 'string' && !ids.has(clip.id))
    .slice(0, MAX_AUDIO_ITEMS - current.clips.length);
  if (!additions.length) return;
  const previous = await readFile(manifest);
  const backup = join(destination, 'manifest.before-bundled-import.json');
  try { await copyFile(manifest, backup, 1); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const temporary = `${manifest}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify({ ...current, clips: [...current.clips, ...additions] }, null, 2) + '\n', 'utf8');
  // Single application instance: preserve the old catalog until the atomic swap.
  // The backup above retains the pre-import user manifest for manual recovery.
  if (!(await readFile(manifest)).equals(previous)) throw new Error('语音清单已改变，请重启以重新合并语音包。');
  await rename(temporary, manifest);
}
