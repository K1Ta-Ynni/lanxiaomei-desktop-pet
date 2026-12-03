import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { audioDigest as digestFile } from './audio-normalizer.js';
import { isSong, MAX_SONG_BYTES, MAX_VOICE_BYTES } from './music.js';
import { MAX_AUDIO_ITEMS } from './playlist.js';

const categories = new Set(['voice', 'acapella', 'accompaniment', 'stickers']);
const audioExtensions = new Set(['.mp3', '.wav', '.ogg', '.m4a']);
const stickerExtensions = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const run = promisify(execFile);

export class MediaPackImporter {
  constructor({ userData, extractor, extractArchive, copyMedia = (source, destination) => copyFile(source, destination, 1) }) {
    this.userData = userData;
    this.copyMedia = copyMedia;
    this.extractArchive = extractArchive || ((archive, destination) => {
      return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', extractor, '-ArchivePath', archive, '-Destination', destination],
      { windowsHide: true, timeout: 120000 }).catch(() => { throw new Error('素材包解压失败，请检查 ZIP 内容。'); });
    });
    this.busy = false;
  }

  async install(archive, expectedCategory, { voicesDirectory, manifestPath, stickersDirectory, localStickersDirectory, normalize, storeAudio }) {
    if (this.busy) throw new Error('正在安装素材包，请稍候。');
    if (!categories.has(expectedCategory)) throw new Error('素材包类型无效。');
    this.busy = true;
    const temporary = join(this.userData, 'updates', 'media-pack-' + randomUUID());
    try {
      await mkdir(temporary, { recursive: true });
      await this.extractArchive(archive, temporary);
      const folders = await readdir(temporary, { withFileTypes: true });
      const roots = folders.filter(entry => entry.isDirectory());
      const other = folders.filter(entry => !entry.isDirectory());
      if (roots.length !== 1 || other.length) throw new Error('素材包必须只有一个顶层目录。');
      const packageRoot = join(temporary, roots[0].name);
      const pack = JSON.parse(await readFile(join(packageRoot, 'pack.json'), 'utf8'));
      if (pack.schemaVersion !== 1 || pack.id !== expectedCategory ||
          !Array.isArray(pack.items) || pack.items.length > 200) {
        throw new Error('素材包清单格式不正确或类型与导入位置不一致。');
      }
      if (pack.id === 'stickers') return await this.installStickers(packageRoot, pack, localStickersDirectory || stickersDirectory,
        localStickersDirectory ? stickersDirectory : undefined);
      return await this.installAudio(packageRoot, pack, voicesDirectory, normalize, manifestPath, storeAudio);
    } finally {
      await rm(temporary, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }).catch(() => {});
      this.busy = false;
    }
  }

  async validatedFiles(packageRoot, items, allowedExtensions, maxBytes) {
    const files = [];
    const ids = new Set();
    const names = new Set();
    for (const item of items) {
      if (typeof item?.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/u.test(item.id) || ids.has(item.id) ||
          typeof item.file !== 'string' || !/^media\/[^/\\:<>"|?*\u0000-\u001f]+$/u.test(item.file)) {
        throw new Error('素材包中的文件路径或 ID 无效。');
      }
      ids.add(item.id);
      const name = item.file.slice(6);
      if (names.has(name.toLowerCase()) || !allowedExtensions.has(extname(name).toLowerCase())) throw new Error('素材包文件名重复或格式无效。');
      names.add(name.toLowerCase());
      const path = join(packageRoot, 'media', name);
      const info = await stat(path);
      if (!info.isFile() || info.size === 0 || info.size > maxBytes ||
          typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(item.sha256) || await digestFile(path) !== item.sha256) {
        throw new Error('素材包文件校验失败：' + basename(path));
      }
      files.push({ item, path, bytes: info.size });
    }
    return files;
  }

  async installAudio(packageRoot, pack, voicesDirectory, normalize, manifestPath = join(voicesDirectory, 'manifest.json'), storeAudio) {
    const music = pack.id !== 'voice';
    const files = await this.validatedFiles(packageRoot, pack.items, audioExtensions, music ? MAX_SONG_BYTES : MAX_VOICE_BYTES);
    const current = JSON.parse(await readFile(manifestPath, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '{"clips":[]}';
      throw error;
    }));
    if (!Array.isArray(current.clips)) throw new Error('音频清单格式无效。');
    const existing = new Map(current.clips.map(clip => [clip.id, clip]));
    const destination = join(voicesDirectory, 'packs', pack.id, 'media');
    const additions = [];
    const updated = new Map();
    const installedIds = new Set();
    const candidates = new Map();
    const sizes = new Set(files.map(file => file.bytes));
    for (const clip of current.clips) {
      if (typeof clip?.file !== 'string' || isSong(clip) !== music) continue;
      const path = resolve(voicesDirectory, clip.file);
      const local = relative(voicesDirectory, path);
      if (local.startsWith('..') || isAbsolute(local)) continue;
      const info = await stat(path).catch(() => null);
      if (!info?.isFile() || !sizes.has(info.size)) continue;
      const digest = await digestFile(path);
      if (!candidates.has(digest)) candidates.set(digest, clip);
    }
    const warnings = [];
    for (const { item, path } of files) {
      const label = String(item.label || item.id).slice(0, 60);
      const group = pack.id === 'acapella' ? '清唱' : music ? '伴奏唱歌' : String(item.group || '常用语音').slice(0, 40);
      const match = candidates.get(item.sha256);
      const old = existing.get(item.id);
      if (match) {
        installedIds.add(match.id);
        if (music && (match.label !== label || match.group !== group)) updated.set(match.id, { ...match, label, group });
        continue;
      }
      if (old) { warnings.push('已保留同 ID 的本地音频：' + label); continue; }
      const filename = basename(item.file);
      const target = join(destination, filename);
      if (current.clips.length + additions.length >= MAX_AUDIO_ITEMS) throw new Error(`安装后音频库不能超过 ${MAX_AUDIO_ITEMS} 项。`);
      let file = 'packs/' + pack.id + '/media/' + filename;
      if (storeAudio) file = await storeAudio(path, item.sha256);
      else {
        await mkdir(destination, { recursive: true });
        try { await this.copyMedia(path, target); }
        catch (error) {
          if (error.code !== 'EEXIST' || await digestFile(target) !== item.sha256) throw error;
        }
      }
      const clip = { id: item.id, label, file,
        group, text: String(item.text || '').slice(0, 160), duration: Number.isFinite(item.duration) && item.duration > 0 ? item.duration : 0,
        random: !music && item.random !== false, music };
      additions.push(clip);
      installedIds.add(clip.id);
      candidates.set(item.sha256, clip);
    }
    if (additions.length || updated.size) {
      const temporary = manifestPath + '.' + randomUUID() + '.tmp';
      try {
        const clips = current.clips.map(clip => updated.get(clip.id) || clip);
        await writeFile(temporary, JSON.stringify({ ...current, clips: [...clips, ...additions] }, null, 2) + '\n', 'utf8');
        await rename(temporary, manifestPath);
      } catch (error) { await rm(temporary, { force: true }).catch(() => {}); throw error; }
    }
    const normalized = additions.length ? await normalize(additions.map(item => item.id)) : { warnings: [] };
    return { imported: additions.length, updated: updated.size, duplicates: files.length - additions.length - updated.size,
      ids: [...installedIds],
      warnings: [...warnings, ...(normalized.warnings || [])] };
  }

  async installStickers(packageRoot, pack, stickersDirectory, sharedDirectory) {
    const files = await this.validatedFiles(packageRoot, pack.items, stickerExtensions, 10 * 1024 * 1024);
    await mkdir(stickersDirectory, { recursive: true });
    const existingNames = new Set();
    const existingHashes = new Map();
    for (const directory of [stickersDirectory, ...(sharedDirectory ? [sharedDirectory] : [])]) {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        existingNames.add(entry.name.toLowerCase());
        existingHashes.set(await digestFile(join(directory, entry.name)), entry.name);
      }
    }
    const ids = [];
    let imported = 0;
    let duplicates = 0;
    for (const { item, path } of files) {
      if (existingHashes.has(item.sha256)) {
        ids.push(existingHashes.get(item.sha256));
        duplicates++;
        continue;
      }
      const originalName = basename(item.file);
      let filename = originalName;
      let target = join(stickersDirectory, filename);
      if (existingNames.has(filename.toLowerCase())) {
        filename = pack.id + '-' + item.id + extname(originalName).toLowerCase();
        target = join(stickersDirectory, filename);
      }
      await this.copyMedia(path, target);
      existingNames.add(filename.toLowerCase());
      existingHashes.set(item.sha256, filename);
      ids.push(filename);
      imported++;
    }
    return { imported, duplicates, ids, warnings: [] };
  }
}
