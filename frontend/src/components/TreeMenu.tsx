import {useLayoutEffect, useRef, type KeyboardEvent} from 'react';
import {set, useStore} from '../store';

// Context menu for explorer rows: arrow keys, Home/End and Escape; a click elsewhere closes it.
export function TreeMenu() {
  const menu = useStore(state => state.menu);
  const ref = useRef<HTMLDivElement>(null);
  const close = () => set({menu: null});
  useLayoutEffect(() => {
    const element = ref.current;
    if (!menu || !element) return;
    // Keep a long menu inside the window when opened near the bottom/right edge.
    const box = element.getBoundingClientRect();
    if (box.bottom > innerHeight) element.style.top = Math.max(0, innerHeight - box.height - 4) + 'px';
    if (box.right > innerWidth) element.style.left = Math.max(0, innerWidth - box.width - 4) + 'px';
    (element.firstElementChild as HTMLElement | null)?.focus();
    const outside = (event: PointerEvent) => { if (!element.contains(event.target as Node)) close(); };
    // Registered after the event that opened the menu has finished.
    const timer = setTimeout(() => document.addEventListener('pointerdown', outside));
    return () => { clearTimeout(timer); document.removeEventListener('pointerdown', outside); };
  }, [menu]);
  if (!menu) return null;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') { close(); return; }
    const items = [...event.currentTarget.children] as HTMLElement[], i = items.indexOf(document.activeElement as HTMLElement);
    const to = ({ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: items.length - 1} as Record<string, number>)[event.key];
    if (to === undefined) return;
    event.preventDefault();
    items[(to + items.length) % items.length].focus();
  };
  return (
    <div ref={ref} className="grid-context-menu" role="menu" style={{left: menu.x + 'px', top: menu.y + 'px'}} onKeyDown={onKeyDown}>
      {menu.items.map(item => (
        <button key={item.label} type="button" role="menuitem" onClick={() => { close(); item.run(); }}>{item.label}</button>
      ))}
    </div>
  );
}
