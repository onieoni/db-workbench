// Base components. Each renders the plain element with the shared classes from style.css (the script-built screens use
// the same classes), so the look is defined once there. Props pass through to the element. Rules: docs/design-system.md.
import type {ButtonHTMLAttributes, InputHTMLAttributes, ReactNode} from 'react';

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
