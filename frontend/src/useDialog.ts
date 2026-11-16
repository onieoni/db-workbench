import {useEffect, useRef} from 'react';

// A modal <dialog> that follows `open`. Escape and form method=dialog close it natively; onClose reports that back.
export function useDialog(open: boolean) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);
  return ref;
}
