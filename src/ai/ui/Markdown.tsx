/**
 * Small, safe markdown renderer for assistant answers. It builds React elements only (no innerHTML), so model text
 * can never inject markup or scripts. Supports headings, paragraphs, bold/italic/inline code, links (http/https
 * only), ordered/unordered lists, block quotes, horizontal rules, fenced code blocks and GFM tables.
 */
import { Fragment, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';

type Block =
  | { t: 'h'; level: number; text: string }
  | { t: 'p'; text: string }
  | { t: 'code'; lang: string; text: string }
  | { t: 'ul' | 'ol'; items: string[] }
  | { t: 'quote'; text: string }
  | { t: 'hr' }
  | { t: 'table'; head: string[]; align: ('left' | 'right' | 'center')[]; rows: string[][] };

const splitRow = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const isSep = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = /^\s*```\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) body.push(lines[i++]);
      i++; // closing fence (or end)
      out.push({ t: 'code', lang: fence[1] ?? '', text: body.join('\n') });
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { out.push({ t: 'h', level: h[1].length, text: h[2].replace(/#+\s*$/, '') }); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push({ t: 'hr' }); i++; continue; }
    if (line.includes('|') && i + 1 < lines.length && isSep(lines[i + 1])) {
      const head = splitRow(line);
      const align = splitRow(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left') as 'left' | 'right' | 'center');
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(splitRow(lines[i++]));
      out.push({ t: 'table', head, align, rows });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push({ t: 'quote', text: body.join(' ') });
      continue;
    }
    const ul = /^\s*[-*•+]\s+/, ol = /^\s*\d+[.)]\s+/;
    if (ul.test(line) || ol.test(line)) {
      const kind = ul.test(line) ? 'ul' : 'ol';
      const re = kind === 'ul' ? ul : ol;
      const items: string[] = [];
      while (i < lines.length && (re.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        if (re.test(lines[i])) items.push(lines[i].replace(re, ''));
        else items[items.length - 1] += ` ${lines[i].trim()}`;
        i++;
      }
      out.push({ t: kind, items });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4})\s|^\s*```|^\s*>|^\s*[-*•+]\s+|^\s*\d+[.)]\s+/.test(lines[i]) && !(lines[i].includes('|') && i + 1 < lines.length && isSep(lines[i + 1]))) para.push(lines[i++]);
    if (!para.length) { para.push(lines[i++]); }
    out.push({ t: 'p', text: para.join('\n') });
  }
  return out;
}

const SAFE_URL = /^https?:\/\/[^\s<>"']+$/i;

/** Inline: `code`, **bold**, *italic* / _italic_, [text](https://…). Plain text otherwise. */
export function renderInline(text: string, keyBase = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(__[^_\n]+__)|(\*[^*\n]+\*)|(_[^_\s][^_\n]*_)(?!\w)|(\[[^\]\n]+\]\([^)\s]+\))/g;
  let last = 0, k = 0, m: RegExpExecArray | null;
  const push = (s: string) => { if (!s) return; const parts = s.split('\n'); parts.forEach((p, idx) => { if (idx) out.push(<br key={`${keyBase}-br${k++}`} />); if (p) out.push(p); }); };
  while ((m = re.exec(text))) {
    push(text.slice(last, m.index));
    const tok = m[0];
    const key = `${keyBase}-${k++}`;
    if (m[1]) out.push(<code key={key} className="rounded bg-white/[0.07] px-1 py-0.5 font-mono text-[0.85em] text-gold-200">{tok.slice(1, -1)}</code>);
    else if (m[2] || m[3]) out.push(<strong key={key} className="font-semibold text-ink-100">{renderInline(tok.slice(2, -2), key)}</strong>);
    else if (m[4] || m[5]) out.push(<em key={key}>{renderInline(tok.slice(1, -1), key)}</em>);
    else if (m[6]) {
      const lm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok)!;
      if (SAFE_URL.test(lm[2])) out.push(<a key={key} href={lm[2]} target="_blank" rel="noopener noreferrer nofollow" className="text-gold-400 underline underline-offset-2">{lm[1]}</a>);
      else out.push(lm[1]);
    }
    last = m.index + tok.length;
  }
  push(text.slice(last));
  return out;
}

function CodeBlock({ lang, text }: { lang: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="group relative my-2 overflow-hidden rounded-xl border border-white/5 bg-ink-950">
      <div className="flex items-center justify-between border-b border-white/5 px-3 py-1 text-[10.5px] uppercase tracking-wider text-ink-400">
        <span>{lang || 'code'}</span>
        <button type="button" className="-mr-2 flex min-h-[36px] items-center gap-1 rounded-lg px-2 text-ink-400 transition-colors hover:bg-white/[0.05] hover:text-ink-100 active:scale-95" onClick={() => { navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {}); }} aria-label="Copy code">
          {copied ? <Check size={12} /> : <Copy size={12} />}{copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto overscroll-x-contain p-3 text-[12.5px] leading-relaxed text-ink-200"><code>{text}</code></pre>
    </div>
  );
}

export function Markdown({ text, className = '' }: { text: string; className?: string }) {
  const blocks = parseMarkdown(text);
  return (
    <div className={`space-y-2 text-sm leading-relaxed text-ink-200 ${className}`}>
      {blocks.map((b, i) => {
        const key = `b${i}`;
        switch (b.t) {
          case 'h': {
            const cls = b.level <= 2 ? 'text-base font-semibold text-ink-100' : 'text-sm font-semibold text-ink-100';
            return <div key={key} role="heading" aria-level={b.level} className={`${cls} break-words pt-1`}>{renderInline(b.text, key)}</div>;
          }
          case 'p': return <p key={key} className="break-words [overflow-wrap:anywhere]">{renderInline(b.text, key)}</p>;
          case 'code': return <CodeBlock key={key} lang={b.lang} text={b.text} />;
          case 'hr': return <hr key={key} className="border-white/10" />;
          case 'quote': return <blockquote key={key} className="break-words rounded-r-xl border-l-2 border-gold-500/60 bg-gold-500/[0.05] px-3 py-2 text-ink-200 [overflow-wrap:anywhere]">{renderInline(b.text, key)}</blockquote>;
          case 'ul': return <ul key={key} className="space-y-1 pl-1">{b.items.map((it, j) => <li key={j} className="flex gap-2"><span className="mt-[0.55em] h-1.5 w-1.5 shrink-0 rounded-full bg-gold-500/70" /><span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{renderInline(it, `${key}-${j}`)}</span></li>)}</ul>;
          case 'ol': return <ol key={key} className="list-decimal space-y-1 pl-5 marker:text-ink-400">{b.items.map((it, j) => <li key={j} className="break-words [overflow-wrap:anywhere]">{renderInline(it, `${key}-${j}`)}</li>)}</ol>;
          case 'table': return (
            <div key={key} className="max-w-full overflow-x-auto overscroll-x-contain rounded-xl border border-white/5">
              <table className="w-full border-collapse text-xs">
                <thead className="bg-white/[0.04] text-ink-300"><tr>{b.head.map((h, j) => <th key={j} className="min-w-[72px] max-w-[220px] px-2.5 py-1.5 align-bottom font-semibold" style={{ textAlign: b.align[j] ?? 'left' }}>{renderInline(h, `${key}-h${j}`)}</th>)}</tr></thead>
                <tbody>{b.rows.map((r, j) => <tr key={j} className="border-t border-white/5">{b.head.map((_, c) => <td key={c} className="min-w-[72px] max-w-[220px] break-words px-2.5 py-1.5 align-top tabular-nums text-ink-200" style={{ textAlign: b.align[c] ?? 'left' }}>{renderInline(r[c] ?? '', `${key}-${j}-${c}`)}</td>)}</tr>)}</tbody>
              </table>
            </div>
          );
          default: return <Fragment key={key} />;
        }
      })}
    </div>
  );
}
