"""Builds the four TradingView scripts from one shared engine per indicator, so the indicator and the
strategy version can never drift apart. Run:  python build.py"""
import pathlib
import re

here = pathlib.Path(__file__).parent
src = here / 'src'
heads = dict(re.findall(r'@@([\w-]+)\n(.*?)(?=\n@@|\Z)', (src / 'headers.txt').read_text(encoding='utf8'), re.S))
jobs = {
    'aurum-ai-sniper-v1.pine': ('sniper-indicator', 'sniper-core.pine', 'sniper-indicator-tail.pine'),
    'aurum-ai-sniper-v1-strategy.pine': ('sniper-strategy', 'sniper-core.pine', 'sniper-strategy-tail.pine'),
    'aurum-msnr-fibonacci-sniper.pine': ('msnr-indicator', 'msnr-core.pine', 'msnr-indicator-tail.pine'),
    'aurum-msnr-fibonacci-sniper-strategy.pine': ('msnr-strategy', 'msnr-core.pine', 'msnr-strategy-tail.pine'),
}
for out, (h, core, tail) in jobs.items():
    parts = [heads[h].strip(), '', (src / core).read_text(encoding='utf8').strip(), (src / tail).read_text(encoding='utf8').rstrip(), '']
    text = '\n'.join(parts)
    with open(here / out, 'w', encoding='utf8', newline='\n') as fh:
        fh.write(text)
    print(out, len(text.splitlines()), 'lines')
