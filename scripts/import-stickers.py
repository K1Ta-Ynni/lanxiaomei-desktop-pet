"""Import sticker images into the categorized local media source."""
from hashlib import sha256
from pathlib import Path
import json
import re
import shutil
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT.parent / 'workspace' / 'incoming' / 'stickers'
TARGET = ROOT / 'assets' / 'voices' / 'packs' / 'stickers' / 'media'
PACK = TARGET.parent / 'pack.json'
TARGET.mkdir(parents=True, exist_ok=True)
pack = json.loads(PACK.read_text(encoding='utf-8')) if PACK.exists() else {
    'schemaVersion': 1, 'id': 'stickers', 'title': '蓝小妹表情包', 'items': []}
rows = pack.get('items', [])
by_hash = {row['sha256']: row for row in rows}
number = max([int(match.group(1)) for row in rows
              if (match := re.fullmatch(r'lanjie-(\d+)\.[^.]+', Path(row['file']).name))] + [0])

for source in sorted(SOURCE.iterdir()):
    if source.suffix.lower() not in {'.png', '.jpg', '.jpeg', '.webp', '.gif'}:
        continue
    digest = sha256(source.read_bytes()).hexdigest()
    with Image.open(source) as image:
        image.verify()
    if digest in by_hash:
        continue
    number += 1
    filename = f'lanjie-{number:03}{source.suffix.lower()}'
    target = TARGET / filename
    shutil.copyfile(source, target)
    item = {'id': target.stem, 'label': f'表情 {number:03}', 'file': 'media/' + filename,
            'animated': target.suffix.lower() == '.gif', 'sha256': digest}
    rows.append(item)
    by_hash[digest] = item

PACK.write_text(json.dumps({**pack, 'items': rows}, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
print(f'Imported {len(rows)} stickers; GIF bytes are preserved.')
