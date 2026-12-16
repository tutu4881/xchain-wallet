# build/icon.png (1024) -> build/icon.ico (Windows) and build/icons/<n>x<n>.png (Linux)
import os
from PIL import Image
here = os.path.join(os.path.dirname(__file__), '..', 'build')
im = Image.open(os.path.join(here, 'icon.png')).convert('RGBA')
im.save(os.path.join(here, 'icon.ico'), sizes=[(s, s) for s in (16, 24, 32, 48, 64, 128, 256)])
os.makedirs(os.path.join(here, 'icons'), exist_ok=True)
for s in (16, 32, 48, 64, 128, 256, 512):
    im.resize((s, s), Image.LANCZOS).save(os.path.join(here, 'icons', f'{s}x{s}.png'))
