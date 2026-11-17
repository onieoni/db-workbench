// Base components. Each renders the plain element with the shared classes from style.css (the script-built screens use
// the same classes), so the look is defined once there. Props pass through to the element. Rules: docs/design-system.md.
import type {ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, Ref} from 'react';
import {flushSync} from 'react-dom';

const join = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ') || undefined;

export type ButtonVariant = 'secondary' | 'primary' | 'quiet' | 'danger' | 'danger-solid';
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {variant?: ButtonVariant};

// Default type is "button"; pass type="submit" for a form's submit button.
export function Button({variant = 'secondary', className, type = 'button', ...props}: ButtonProps) {
  return <button type={type} className={join(variant !== 'secondary' && variant, className)} {...props} />;
}

// Icon-only button: the label is required and becomes the accessible name and tooltip.
export function IconButton({label, className, type = 'button', title, ...props}: ButtonProps & {label: string}) {
  return <button type={type} className={join('icon-button', className)} aria-label={label} title={title ?? label} {...props} />;
}

// Label above its control, with optional help text below.
export function Field({label, help, helpId, className, hidden, children}: {label: ReactNode; help?: ReactNode; helpId?: string; className?: string; hidden?: boolean; children: ReactNode}) {
  return <label className={className} hidden={hidden}>{label}{children}{help !== undefined && <small id={helpId}>{help}</small>}</label>;
}

// Checkbox or radio with its text on the right.
export function Check({children, className, type = 'checkbox', ...props}: InputHTMLAttributes<HTMLInputElement>) {
  return <label className={join('check', className)}><input type={type} {...props} />{children}</label>;
}

export function Badge({tone, className, children, id}: {tone?: 'production'; className?: string; children: ReactNode; id?: string}) {
  return <span id={id} className={join('badge', tone, className)}>{children}</span>;
}

export function EmptyState({children, className}: {children: ReactNode; className?: string}) {
  return <div className={join('empty', className)}>{children}</div>;
}

type CloseProps = ButtonHTMLAttributes<HTMLButtonElement> & {[data: `data-${string}`]: string};

// Top row of a dialog: small uppercase context line, title, optional lines under it, and the ✕ close button.
export function DialogHeading({eyebrow, title, titleId, children, onClose, closeProps}: {eyebrow?: ReactNode; title: ReactNode; titleId?: string; children?: ReactNode; onClose: () => void; closeProps?: CloseProps}) {
  return (
    <div className="dialog-heading">
      <div>
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h2 id={titleId}>{title}</h2>
        {children}
      </div>
      <IconButton label="닫기" onClick={onClose} {...closeProps}>✕</IconButton>
    </div>
  );
}

type Tab = {key: string; label: ReactNode; props?: CloseProps};

// Underlined section tabs (role=tablist). Arrow keys, Home and End move the selection and focus, wrapping at the ends;
// only the selected tab is in the Tab order. Extra controls for the row (an action button) go in children.
export function Tabs({tabs, selected, onSelect, label, id, className, listRef, children}: {tabs: Tab[]; selected: string; onSelect: (key: string) => void; label?: string; id?: string; className?: string; listRef?: Ref<HTMLDivElement>; children?: ReactNode}) {
  return (
    <div id={id} className={join('tab-list', className)} role="tablist" aria-label={label} ref={listRef}>
      {tabs.map((tab, i) => (
        <button key={tab.key} type="button" role="tab" aria-selected={tab.key === selected} tabIndex={tab.key === selected ? 0 : -1}
          className={tab.key === selected ? 'active' : undefined} onClick={() => onSelect(tab.key)}
          onKeyDown={event => {
            const to = ({ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1} as Record<string, number>)[event.key];
            if (to === undefined) return;
            event.preventDefault();
            const k = (to + tabs.length) % tabs.length, list = event.currentTarget.parentElement!;
            flushSync(() => onSelect(tabs[k].key));
            (list.querySelectorAll('[role=tab]')[k] as HTMLElement).focus();
          }} {...tab.props}>{tab.label}</button>
      ))}
      {children}
    </div>
  );
}
