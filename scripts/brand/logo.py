# Draws the Stashify logo and mark as plain SVG paths (no font needed to view them).
# Needs fonttools and brotli: python3 -m pip install fonttools brotli; run: python3 scripts/brand/logo.py
import sys, json
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.boundsPen import BoundsPen
def run(path, text, wght, size):
    f=TTFont(path)
    if 'fvar' in f: f=instantiateVariableFont(f,{'wght':wght})
    gs=f.getGlyphSet(); cmap=f.getBestCmap(); upm=f['head'].unitsPerEm
    hmtx=f['hmtx']; s=size/upm; x=0; out=[]; boxes=[]
    for ch in text:
        g=cmap[ord(ch)]; pen=SVGPathPen(gs); gs[g].draw(pen)
        bp=BoundsPen(gs); gs[g].draw(bp)
        d=pen.getCommands()
        out.append(f'<path transform="translate({x*s:.2f} 0) scale({s:.5f} {-s:.5f})" d="{d}"/>')
        if bp.bounds: boxes.append((ch,(x+bp.bounds[0])*s,(x+bp.bounds[2])*s,bp.bounds[1]*s,bp.bounds[3]*s))
        x+=hmtx[g][0]
    return {'paths':out,'width':x*s,'boxes':boxes,'asc':f['OS/2'].sTypoAscender*s,'xh':getattr(f['OS/2'],'sxHeight',0)*s}
import json, os

ROOT=os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
F=os.path.join(ROOT,'node_modules/@fontsource-variable')
SANS=F+'/figtree/files/figtree-latin-wght-normal.woff2'
SERIF_I=F+'/literata/files/literata-latin-wght-italic.woff2'
OUT=os.environ.get('OUT',os.path.join(ROOT,'docs/brand'))
os.makedirs(OUT,exist_ok=True)
THEMES={
 'light':dict(ink='#23211d',paper='#fbf9f4',ai='#34407a',amber='#b0832c'),
 'dark': dict(ink='#ebe6dc',paper='#211f1c',ai='#a9b4ec',amber='#e0b25a'),
}
q=run(SERIF_I,'?',600,19)
def mark(t, ox=0, oy=0):
    qb=q['boxes'][0]; qw=qb[2]-qb[1]; qh=qb[4]-qb[3]
    qx=50-qw/2-qb[1]+0.6; qy=31+qh/2-qb[4]+qh-0.2  # baseline so glyph is centred
    qpaths=''.join(q['paths'])
    return f'''<g transform="translate({ox} {oy})">
  <rect x="5" y="7" width="41" height="50" rx="10" fill="{t['paper']}" stroke="{t['ink']}" stroke-width="3.2"/>
  <g stroke="{t['ink']}" stroke-width="3.6" stroke-linecap="round">
    <line x1="14" y1="20" x2="35" y2="20"/>
    <line x1="14" y1="30" x2="37" y2="30"/>
    <line x1="14" y1="44" x2="27" y2="44"/>
  </g>
  <line x1="14.5" y1="35.6" x2="37" y2="35.6" stroke="{t['amber']}" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="0.01 4.4"/>
  <circle cx="50" cy="31" r="11.5" fill="{t['ai']}" stroke="{t['paper']}" stroke-width="3"/>
  <g fill="{t['paper']}" transform="translate({qx:.2f} {qy:.2f})">{qpaths}</g>
</g>'''
def logo(name,t):
    stash=run(SANS,'stash',760,64); ify=run(SERIF_I,'\u0131fy',560,64)
    base=57; x0=80
    sx=x0; ix=x0+stash['width']+2
    ib=ify['boxes'][0]; dotx=ix+(ib[1]+ib[2])/2+3.2; doty=base-ify['xh']-9.5
    w=ix+ify['width']+6; h=80
    svg=f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w:.0f} {h}" width="{w*1.25:.0f}" height="{h*1.25:.0f}" role="img" aria-label="Stashify">
<title>Stashify</title>
{mark(t,0,8)}
<g fill="{t['ink']}" transform="translate({sx:.2f} {base})">{''.join(stash['paths'])}</g>
<g fill="{t['ai']}" transform="translate({ix:.2f} {base})">{''.join(ify['paths'])}</g>
<circle cx="{dotx:.2f}" cy="{doty:.2f}" r="5" fill="{t['amber']}"/>
</svg>
'''
    open(f'{OUT}/{name}','w').write(svg)
for k,t in THEMES.items():
    logo('logo.svg' if k=='light' else 'logo-dark.svg',t)
    open(f'{OUT}/mark{"" if k=="light" else "-dark"}.svg','w').write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" role="img" aria-label="Stashify"><title>Stashify</title>{mark(t)}</svg>\n')
print('done')
