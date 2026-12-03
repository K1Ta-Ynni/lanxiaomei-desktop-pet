import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { MediaPackImporter } from '../src/media-packs.js';

const sha256 = value => createHash('sha256').update(value).digest('hex');

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'media-pack-test-'));
  const incoming = join(root, 'incoming');
  const voice = join(incoming, 'voice');
  const sticker = join(incoming, 'stickers');
  await mkdir(join(voice, 'media'), { recursive: true });
  await mkdir(join(sticker, 'media'), { recursive: true });
  const audio = Buffer.from('audio-payload');
  const image = Buffer.from('image-payload');
  await writeFile(join(voice, 'media', 'short.mp3'), audio);
  await writeFile(join(sticker, 'media', 'lanjie-001.png'), image);
  await writeFile(join(voice, 'pack.json'), JSON.stringify({ schemaVersion: 1, id: 'voice', items: [
    { id: 'voice-short', label: '短音效', group: '我的语音', file: 'media/short.mp3', duration: 2, random: true, music: false, sha256: sha256(audio) },
  ] }));
  await writeFile(join(sticker, 'pack.json'), JSON.stringify({ schemaVersion: 1, id: 'stickers', items: [
    { id: 'lanjie-001', label: '表情 001', file: 'media/lanjie-001.png', sha256: sha256(image) },
  ] }));
  const destination = join(root, 'profile', 'media');
  const importer = new MediaPackImporter({ userData: join(root, 'profile'), extractArchive: async (source, target) => {
    await cp(source, join(target, basename(source)), { recursive: true });
  } });
  return { root, incoming, destination, importer, audio, image };
}

test('installs categorized voice and sticker packs, skips stable duplicates, and verifies hashes', async () => {
  const data = await fixture();
  try {
    const voicesDirectory = join(data.destination, 'voices');
    const stickersDirectory = join(data.destination, 'stickers');
    await mkdir(voicesDirectory, { recursive: true });
    await writeFile(join(voicesDirectory, 'manifest.json'), JSON.stringify({ clips: [] }));
    const normalizeCalls = [];
    const normalize = async ids => { normalizeCalls.push(ids); return { warnings: [] }; };
    const firstVoice = await data.importer.install(join(data.incoming, 'voice'), 'voice',
      { voicesDirectory, stickersDirectory, normalize });
    assert.equal(firstVoice.imported, 1);
    assert.equal(firstVoice.duplicates, 0);
    assert.deepEqual(normalizeCalls, [['voice-short']]);
    const manifestPath = join(voicesDirectory, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    assert.deepEqual(manifest.clips.map(({ id, group, random }) => [id, group, random]), [['voice-short', '我的语音', true]]);
    const savedAudio = await readFile(join(voicesDirectory, manifest.clips[0].file));
    assert.deepEqual(savedAudio, data.audio);
    const secondVoice = await data.importer.install(join(data.incoming, 'voice'), 'voice',
      { voicesDirectory, stickersDirectory, normalize });
    assert.equal(secondVoice.imported, 0);
    assert.equal(secondVoice.updated, 0);
    assert.equal(secondVoice.duplicates, 1);
    assert.equal(JSON.parse(await readFile(manifestPath, 'utf8')).clips.length, 1);
    const firstSticker = await data.importer.install(join(data.incoming, 'stickers'), 'stickers',
      { voicesDirectory, stickersDirectory, normalize });
    assert.equal(firstSticker.imported, 1);
    const secondSticker = await data.importer.install(join(data.incoming, 'stickers'), 'stickers',
      { voicesDirectory, stickersDirectory, normalize });
    assert.equal(secondSticker.imported, 0);
    assert.equal(secondSticker.duplicates, 1);
    assert.deepEqual(await readFile(join(stickersDirectory, 'lanjie-001.png')), data.image);
    await assert.rejects(data.importer.install(join(data.incoming, 'voice'), 'acapella',
      { voicesDirectory, stickersDirectory, normalize }), /类型/u);
  } finally { await rm(data.root, { recursive: true, force: true }); }
});

test('rejects a pack whose file bytes do not match its manifest', async () => {
  const data = await fixture();
  try {
    await writeFile(join(data.incoming, 'voice', 'media', 'short.mp3'), 'changed audio');
    await assert.rejects(data.importer.install(join(data.incoming, 'voice'), 'voice', {
      voicesDirectory: join(data.destination, 'voices'),
      stickersDirectory: join(data.destination, 'stickers'),
      normalize: async () => ({ warnings: [] }),
    }), /校验失败/u);
  } finally { await rm(data.root, { recursive: true, force: true }); }
});
