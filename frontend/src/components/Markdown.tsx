import {Fragment} from 'react';
import {parseMarkdown, type Block} from '../knowledge';

// Markdown subset as React text (never HTML).
function Parts({parts}: {parts: {text: string; bold?: boolean; code?: boolean; href?: string}[]}) {
  return <>{parts.map((p, i) => p.bold ? <strong key={i}>{p.text}</strong> : p.code ? <code key={i}>{p.text}</code>
    : p.href ? <span key={i} className="note-link" title={p.href}>{p.text}</span> : <Fragment key={i}>{p.text}</Fragment>)}</>;
}

export function Markdown({text}: {text: string}) {
  return <>{parseMarkdown(text).map((block: Block, i) => {
    if (block.type === 'heading') return block.level <= 1 ? <h3 key={i}><Parts parts={block.content} /></h3> : <h4 key={i}><Parts parts={block.content} /></h4>;
    if (block.type === 'p' || block.type === 'quote') {
      return block.type === 'p' ? <p key={i}><Parts parts={block.content} /></p> : <blockquote key={i}><Parts parts={block.content} /></blockquote>;
    }
    if (block.type === 'pre') return <pre key={i}>{block.text}</pre>;
    if (!('items' in block)) return null;
    const List = block.type;
    return <List key={i}>{block.items.map((item, j) => <li key={j}><Parts parts={item} /></li>)}</List>;
  })}</>;
}
