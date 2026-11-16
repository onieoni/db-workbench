// /static/theme-boot.js: applies the saved theme before the first paint and keeps a copy in local storage.
declare const DbwTheme: {
  get(): 'system' | 'light' | 'dark';
  set(value: string): void;
};
